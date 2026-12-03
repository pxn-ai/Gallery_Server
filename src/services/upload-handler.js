/**
 * Zero-Dependency Streaming Multipart / Binary Media Uploader
 *
 * Streams incoming uploads directly to temporary storage while hashing (SHA-256)
 * so exact library duplicates are skipped automatically without writing duplicates.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const scanner = require('../scanner');
const fileOps = require('./file-ops');
const { getThumbnail } = require('../thumbnailer');

function computeFileHashSync(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(65536);
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function findExactDuplicateByHash(fileSize, sha256) {
  const sameSizeRows = db.getActiveMediaBySize(fileSize);
  for (const row of sameSizeRows) {
    let h = row.file_hash;
    if (!h && fs.existsSync(row.file_path)) {
      try {
        h = computeFileHashSync(row.file_path);
        db.setFileHash(row.id, h);
      } catch (_) {}
    }
    if (h && h === sha256) {
      return row;
    }
  }
  return null;
}

async function finalizeUploadedPart({ tmpPath, originalName, fileSize, sha256, targetBaseFolder }) {
  const baseName = path.basename(originalName || 'upload.bin').replace(/[\0/\\]/g, '_');
  const ext = path.extname(baseName).toLowerCase();
  const supported = scanner.PHOTO_EXTS.has(ext) || scanner.VIDEO_EXTS.has(ext);

  if (!supported) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    return { status: 'unsupported', name: baseName, error: `Unsupported extension: ${ext || '(none)'}` };
  }

  const dup = findExactDuplicateByHash(fileSize, sha256);
  if (dup) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    return {
      status: 'skipped_duplicate',
      name: baseName,
      duplicateOfId: dup.id,
      duplicateOfName: path.basename(dup.file_path),
    };
  }

  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const { abs: destDir } = fileOps.sanitizeSubfolderRelative(`${targetBaseFolder}/${ym}`, config.UPLOAD_DIR_NAME);
  const destPath = fileOps.resolveCollisionSafePath(destDir, baseName);

  fileOps.moveFileAtomicWithFallback(tmpPath, destPath);
  const mediaRow = await scanner.indexSingleFile(destPath, sha256);
  getThumbnail(mediaRow, { priority: 'high' }).catch(() => {});

  return {
    status: 'uploaded',
    name: mediaRow.file_name,
    id: mediaRow.id,
    media: mediaRow,
  };
}

function parseUploadStream(req, { targetBaseFolder }) {
  return new Promise((resolve, reject) => {
    const tmpUploadDir = path.join(config.TRASH_DIR, '.upload_tmp');
    fs.mkdirSync(tmpUploadDir, { recursive: true });

    const contentType = req.headers['content-type'] || '';
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);

    // Raw binary single-file fallback (when Content-Type is not multipart/form-data)
    if (!boundaryMatch) {
      const rawName = typeof req.query?.filename === 'string' ? req.query.filename : `upload_${Date.now()}.jpg`;
      const tmpPath = path.join(tmpUploadDir, `raw_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.part`);
      const ws = fs.createWriteStream(tmpPath);
      const hasher = crypto.createHash('sha256');
      let size = 0;

      req.on('data', (chunk) => {
        size += chunk.length;
        hasher.update(chunk);
        if (!ws.write(chunk)) req.pause();
      });
      ws.on('drain', () => req.resume());
      req.on('error', (err) => {
        ws.destroy();
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
        reject(err);
      });
      req.on('end', () => ws.end());
      ws.on('finish', async () => {
        try {
          const item = await finalizeUploadedPart({
            tmpPath,
            originalName: rawName,
            fileSize: size,
            sha256: hasher.digest('hex'),
            targetBaseFolder,
          });
          resolve([item]);
        } catch (err) {
          reject(err);
        }
      });
      return;
    }

    const boundary = boundaryMatch[1] || boundaryMatch[2];
    const startDelim = Buffer.from(`--${boundary}`);
    const partDelim = Buffer.from(`\r\n--${boundary}`);
    const headerSep = Buffer.from('\r\n\r\n');

    let buffer = Buffer.alloc(0);
    let state = 'PREAMBLE'; // PREAMBLE | HEADERS | BODY_FILE | BODY_FIELD | DONE
    let currentPart = null;
    let folderOverride = targetBaseFolder;
    const finalizedTasks = [];

    function finishCurrentPart() {
      if (!currentPart) return;
      const part = currentPart;
      currentPart = null;

      if (part.isFile) {
        finalizedTasks.push(
          new Promise((resPart) => {
            part.ws.end(() => {
              finalizeUploadedPart({
                tmpPath: part.tmpPath,
                originalName: part.filename,
                fileSize: part.size,
                sha256: part.hasher.digest('hex'),
                targetBaseFolder: folderOverride,
              })
                .then(resPart)
                .catch((err) => {
                  try { if (fs.existsSync(part.tmpPath)) fs.unlinkSync(part.tmpPath); } catch (_) {}
                  resPart({ status: 'error', name: part.filename, error: err.message });
                });
            });
          })
        );
      } else if (part.fieldName === 'targetFolder') {
        const val = Buffer.concat(part.fieldChunks).toString('utf8').trim();
        if (val) folderOverride = val;
      }
    }

    function processBuffer() {
      let progress = true;
      while (progress && state !== 'DONE') {
        progress = false;

        if (state === 'PREAMBLE') {
          const idx = buffer.indexOf(startDelim);
          if (idx === -1) {
            if (buffer.length > startDelim.length + 4) {
              buffer = buffer.subarray(buffer.length - startDelim.length - 4);
            }
            break;
          }
          const after = idx + startDelim.length;
          if (buffer.length < after + 2) break;
          if (buffer[after] === 0x2d && buffer[after + 1] === 0x2d) {
            state = 'DONE';
            break;
          }
          if (buffer[after] === 0x0d && buffer[after + 1] === 0x0a) {
            buffer = buffer.subarray(after + 2);
            state = 'HEADERS';
            progress = true;
          } else {
            buffer = buffer.subarray(after);
            state = 'HEADERS';
            progress = true;
          }
        } else if (state === 'HEADERS') {
          const hEnd = buffer.indexOf(headerSep);
          if (hEnd === -1) break;
          const headerText = buffer.subarray(0, hEnd).toString('utf8');
          buffer = buffer.subarray(hEnd + 4);

          const dispLine = headerText.split(/\r?\n/).find(l => /^content-disposition:/i.test(l)) || '';
          const nameMatch = dispLine.match(/\bname="([^"]*)"/i);
          const fileMatch = dispLine.match(/\bfilename="([^"]*)"/i);

          if (fileMatch && fileMatch[1]) {
            const tmpPath = path.join(tmpUploadDir, `up_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.part`);
            currentPart = {
              isFile: true,
              filename: fileMatch[1],
              tmpPath,
              ws: fs.createWriteStream(tmpPath),
              hasher: crypto.createHash('sha256'),
              size: 0,
            };
            state = 'BODY_FILE';
          } else {
            currentPart = {
              isFile: false,
              fieldName: nameMatch ? nameMatch[1] : '',
              fieldChunks: [],
            };
            state = 'BODY_FIELD';
          }
          progress = true;
        } else if (state === 'BODY_FILE' || state === 'BODY_FIELD') {
          const nextIdx = buffer.indexOf(partDelim);
          if (nextIdx !== -1) {
            const chunkToWrite = buffer.subarray(0, nextIdx);
            if (chunkToWrite.length > 0) {
              if (currentPart.isFile) {
                currentPart.size += chunkToWrite.length;
                currentPart.hasher.update(chunkToWrite);
                currentPart.ws.write(chunkToWrite);
              } else {
                currentPart.fieldChunks.push(chunkToWrite);
              }
            }
            finishCurrentPart();

            const afterDelim = nextIdx + partDelim.length;
            if (buffer.length >= afterDelim + 2 && buffer[afterDelim] === 0x2d && buffer[afterDelim + 1] === 0x2d) {
              buffer = Buffer.alloc(0);
              state = 'DONE';
              break;
            }
            if (buffer.length >= afterDelim + 2 && buffer[afterDelim] === 0x0d && buffer[afterDelim + 1] === 0x0a) {
              buffer = buffer.subarray(afterDelim + 2);
              state = 'HEADERS';
              progress = true;
            } else {
              // Wait for trailing CRLF/-- if chunk cut right at boundary
              buffer = buffer.subarray(nextIdx);
              state = 'PREAMBLE';
              progress = true;
            }
          } else {
            // Keep tail slightly larger than partDelim to catch split boundaries cleanly
            const keepTail = partDelim.length + 4;
            if (buffer.length > keepTail) {
              const safeLen = buffer.length - keepTail;
              const safeChunk = buffer.subarray(0, safeLen);
              if (currentPart.isFile) {
                currentPart.size += safeChunk.length;
                currentPart.hasher.update(safeChunk);
                currentPart.ws.write(safeChunk);
              } else {
                currentPart.fieldChunks.push(safeChunk);
              }
              buffer = buffer.subarray(safeLen);
            }
            break;
          }
        }
      }
    }

    req.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        processBuffer();
      } catch (err) {
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (currentPart?.isFile) {
        currentPart.ws.destroy();
        try { if (fs.existsSync(currentPart.tmpPath)) fs.unlinkSync(currentPart.tmpPath); } catch (_) {}
      }
      reject(err);
    });

    req.on('end', () => {
      try {
        processBuffer();
        if (currentPart) finishCurrentPart();
        Promise.all(finalizedTasks).then(resolve).catch(reject);
      } catch (err) {
        reject(err);
      }
    });
  });
}

async function handleUploadRequest(req) {
  const targetBaseFolder =
    (typeof req.query?.targetFolder === 'string' && req.query.targetFolder.trim()) || config.UPLOAD_DIR_NAME;
  const results = await parseUploadStream(req, { targetBaseFolder });
  const uploaded = results.filter(r => r.status === 'uploaded');
  const skippedDuplicates = results.filter(r => r.status === 'skipped_duplicate');
  const errors = results.filter(r => r.status === 'unsupported' || r.status === 'error');
  return { uploaded, skippedDuplicates, errors, total: results.length };
}

module.exports = { handleUploadRequest };
