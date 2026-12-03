/**
 * Face Clustering — DBSCAN with cosine distance
 *
 * Groups face embeddings into person clusters using DBSCAN while preserving
 * existing person IDs and user-assigned names across incremental runs.
 */
const db = require('../db');

const EPSILON = 0.45;  // Cosine distance threshold for same person (similarity >= 0.55)
const MIN_SAMPLES = 2; // Minimum faces to form a cluster

// Short-lived in-memory cache of assigned face embeddings for incremental matching
let assignedCache = null;
let assignedCacheAt = 0;
const CACHE_TTL_MS = 10000;

function invalidateCache() {
  assignedCache = null;
  assignedCacheAt = 0;
}

/**
 * Compute cosine distance between two embedding vectors (1 - cosine_similarity)
 */
function cosineDistance(a, b) {
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  normA = Math.sqrt(normA);
  normB = Math.sqrt(normB);

  if (normA === 0 || normB === 0) return 2;
  return 1 - (dotProduct / (normA * normB));
}

function blobToFloat32(blob) {
  if (blob instanceof Float32Array) return blob;
  if (Buffer.isBuffer(blob)) {
    return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4);
  }
  return new Float32Array(blob);
}

/**
 * DBSCAN clustering algorithm
 */
function dbscan(points, eps = EPSILON, minPts = MIN_SAMPLES) {
  const n = points.length;
  const labels = new Map();
  let clusterLabel = 0;

  const embeddings = points.map(p => blobToFloat32(p.embedding));

  function regionQuery(idx) {
    const neighbors = [];
    for (let i = 0; i < n; i++) {
      if (i === idx) continue;
      if (cosineDistance(embeddings[idx], embeddings[i]) <= eps) {
        neighbors.push(i);
      }
    }
    return neighbors;
  }

  for (let i = 0; i < n; i++) {
    if (labels.has(i)) continue;

    const neighbors = regionQuery(i);
    if (neighbors.length < minPts - 1) {
      labels.set(i, -1);
      continue;
    }

    labels.set(i, clusterLabel);
    const seedSet = [...neighbors];
    const inSeed = new Set(neighbors);

    for (let j = 0; j < seedSet.length; j++) {
      const q = seedSet[j];
      if (labels.get(q) === -1) {
        labels.set(q, clusterLabel);
      }
      if (labels.has(q)) continue;
      labels.set(q, clusterLabel);

      const qNeighbors = regionQuery(q);
      if (qNeighbors.length >= minPts - 1) {
        for (const nn of qNeighbors) {
          if (!inSeed.has(nn)) {
            inSeed.add(nn);
            seedSet.push(nn);
          }
        }
      }
    }

    clusterLabel++;
  }

  return labels;
}

/**
 * Run full clustering on all face embeddings in the database.
 * Preserves existing person IDs and user-assigned names by matching overlaps
 * BEFORE clearing old assignments.
 */
function clusterAllFaces() {
  console.log('🔗 Running face clustering...');

  const allFaces = db.getAllFacesWithEmbeddings();
  if (allFaces.length === 0) {
    console.log('   No faces to cluster');
    invalidateCache();
    return { clustersCreated: 0, facesAssigned: 0, noise: 0 };
  }

  // Snapshot old face -> person assignments and people metadata before mutating DB
  const oldFacePerson = new Map();
  for (const face of allFaces) {
    if (face.person_id) oldFacePerson.set(face.id, face.person_id);
  }
  const existingPeople = new Map();
  for (const person of db.getAllPeopleRows()) {
    existingPeople.set(person.id, person);
  }

  const labels = dbscan(allFaces);

  const clusters = new Map();
  const noiseFaceIds = [];
  for (const [idx, label] of labels) {
    if (label === -1) {
      noiseFaceIds.push(allFaces[idx].id);
    } else {
      if (!clusters.has(label)) clusters.set(label, []);
      clusters.get(label).push(allFaces[idx].id);
    }
  }

  const transaction = db.db.transaction(() => {
    for (const faceId of noiseFaceIds) {
      db.updateFacePerson(faceId, null);
    }

    const usedPersonIds = new Set();

    // Process clusters with named overlaps first so named people keep priority
    const clusterList = [...clusters.values()].map(faceIds => {
      const counts = new Map();
      for (const fid of faceIds) {
        const pid = oldFacePerson.get(fid);
        if (pid) counts.set(pid, (counts.get(pid) || 0) + 1);
      }
      let hasNamed = false;
      for (const pid of counts.keys()) {
        const ep = existingPeople.get(pid);
        if (ep && (ep.name || ep.relation || ep.category)) {
          hasNamed = true;
          break;
        }
      }
      return { faceIds, counts, hasNamed };
    });

    clusterList.sort((a, b) => {
      if (a.hasNamed !== b.hasNamed) return a.hasNamed ? -1 : 1;
      return b.faceIds.length - a.faceIds.length;
    });

    for (const { faceIds, counts } of clusterList) {
      // Pick highest-confidence face as representative
      let bestFaceId = faceIds[0];
      let bestConfidence = -1;
      for (const faceId of faceIds) {
        const face = db.getFaceById(faceId);
        if (face && face.confidence > bestConfidence) {
          bestConfidence = face.confidence;
          bestFaceId = faceId;
        }
      }

      // Match best unclaimed existing person (named preferred, then largest overlap)
      let matchedPersonId = null;
      let matchedNamed = false;
      let matchedVotes = 0;

      for (const [pid, votes] of counts.entries()) {
        if (usedPersonIds.has(pid)) continue;
        const person = existingPeople.get(pid);
        if (!person) continue;
        const isNamed = !!((person.name && person.name.trim()) || person.relation || person.category);
        if (
          matchedPersonId === null ||
          (isNamed && !matchedNamed) ||
          (isNamed === matchedNamed && votes > matchedVotes)
        ) {
          matchedPersonId = pid;
          matchedNamed = isNamed;
          matchedVotes = votes;
        }
      }

      let personId;
      if (matchedPersonId !== null) {
        personId = matchedPersonId;
        usedPersonIds.add(personId);
        db.updatePersonRepFace(personId, bestFaceId);
      } else {
        const result = db.insertPerson({
          name: null,
          representative_face_id: bestFaceId,
          face_count: faceIds.length,
        });
        personId = result.lastInsertRowid;
        usedPersonIds.add(personId);
      }

      for (const faceId of faceIds) {
        db.updateFacePerson(faceId, personId);
      }
      db.updatePersonFaceCount(personId);
    }

    // Refresh counts on any old people no longer owning clusters, then clean empty rows
    for (const pid of existingPeople.keys()) {
      if (!usedPersonIds.has(pid)) {
        db.updatePersonFaceCount(pid);
      }
    }
    db.deleteEmptyPeople();
  });

  transaction();
  invalidateCache();

  console.log(`   ✅ ${clusters.size} people found, ${noiseFaceIds.length} unmatched faces`);
  return {
    clustersCreated: clusters.size,
    facesAssigned: allFaces.length - noiseFaceIds.length,
    noise: noiseFaceIds.length,
  };
}

/**
 * Try to assign a single new face to an existing person cluster.
 */
function findMatchingPerson(embedding) {
  const now = Date.now();
  if (!assignedCache || now - assignedCacheAt > CACHE_TTL_MS) {
    const allFaces = db.getAllFacesWithEmbeddings();
    assignedCache = [];
    for (const face of allFaces) {
      if (!face.person_id) continue;
      assignedCache.push({
        person_id: face.person_id,
        embedding: blobToFloat32(face.embedding),
      });
    }
    assignedCacheAt = now;
  }

  let bestPersonId = null;
  let bestDist = EPSILON;

  for (const face of assignedCache) {
    const dist = cosineDistance(embedding, face.embedding);
    if (dist < bestDist) {
      bestDist = dist;
      bestPersonId = face.person_id;
    }
  }

  return bestPersonId;
}

module.exports = {
  clusterAllFaces,
  findMatchingPerson,
  cosineDistance,
  blobToFloat32,
  invalidateCache,
};
