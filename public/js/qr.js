/**
 * Zero-Dependency Pure-JS QR Code SVG Generator (Byte mode, ECC Level L)
 * Supports Versions 1..8 (up to 192 UTF-8 bytes — plenty for local/LAN/tunnel share URLs).
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) {
        res[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return res;
}

// Level L Version Specs 1..8: [totalCodewords, ecPerBlock, blocks]
const VERSION_SPECS = [
  null,
  [26, 7, 1],    // V1: 19 data bytes (17 max payload)
  [44, 10, 1],   // V2: 34 data bytes (32 max payload)
  [70, 15, 1],   // V3: 55 data bytes (53 max payload)
  [100, 20, 1],  // V4: 80 data bytes (78 max payload)
  [134, 26, 1],  // V5: 108 data bytes (106 max payload)
  [172, 18, 2],  // V6: 136 data bytes (134 max payload)
  [196, 20, 2],  // V7: 156 data bytes (154 max payload)
  [242, 24, 2],  // V8: 194 data bytes (192 max payload)
];

const ALIGNMENT_CENTERS = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
];

function computeFormatBits(ecBits2, mask3) {
  const data = (ecBits2 << 3) | mask3;
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function buildQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let version = -1;
  for (let v = 1; v < VERSION_SPECS.length; v++) {
    const [totalCw, ecPerBlock, blocks] = VERSION_SPECS[v];
    const dataCap = totalCw - ecPerBlock * blocks;
    if (bytes.length + 2 <= dataCap) {
      version = v;
      break;
    }
  }
  if (version === -1) throw new Error('Share URL too long for QR');

  const [totalCw, ecPerBlock, blocks] = VERSION_SPECS[version];
  const dataCap = totalCw - ecPerBlock * blocks;

  // Encode bits (Byte mode 0100 + 8-bit count)
  const bits = [];
  const pushBits = (val, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const remCapBits = dataCap * 8 - bits.length;
  pushBits(0, Math.min(4, Math.max(0, remCapBits)));
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    dataCw.push(val);
  }
  const padBytes = [0xec, 0x11];
  for (let p = 0; dataCw.length < dataCap; p++) dataCw.push(padBytes[p % 2]);

  // Split into blocks + compute Reed-Solomon EC codewords
  const shortBlockLen = Math.floor(dataCap / blocks);
  const extraBlocks = dataCap % blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  let cursor = 0;
  for (let b = 0; b < blocks; b++) {
    const len = shortBlockLen + (b >= blocks - extraBlocks ? 1 : 0);
    const slice = dataCw.slice(cursor, cursor + len);
    cursor += len;
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, ecPerBlock));
  }

  const finalCodewords = [];
  const maxDataLen = Math.max(...dataBlocks.map(d => d.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < blocks; b++) {
      if (i < dataBlocks[b].length) finalCodewords.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < blocks; b++) finalCodewords.push(ecBlocks[b][i]);
  }

  const size = version * 4 + 17;
  const mod = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    mod[r][c] = val ? 1 : 0;
    isFunc[r][c] = 1;
  };

  const drawFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const dark =
          r >= 0 && r <= 6 && c >= 0 && c <= 6 &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFunc(r0 + r, c0 + c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version];
  for (const r0 of centers) {
    for (const c0 of centers) {
      if ((r0 < 9 && c0 < 9) || (r0 < 9 && c0 > size - 10) || (r0 > size - 10 && c0 < 9)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) === 2 || (dr === 0 && dc === 0);
          setFunc(r0 + dr, c0 + dc, dark);
        }
      }
    }
  }

  // Timing & dark module
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }
  setFunc(size - 8, 8, 1);

  // Reserve format info cells & optional Version (>=7) reserve
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }
    if (i < 8) {
      isFunc[8][size - 1 - i] = 1;
      if (i < 7) isFunc[size - 1 - i][8] = 1;
    }
  }
  if (version >= 7) {
    // Version info 6x3 blocks (V7 = 0x07c94, V8 = 0x085bc)
    let vBits = version === 7 ? 0x07c94 : 0x085bc;
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >> i) & 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits (right-to-left 2-col zig-zag)
  const bitStream = [];
  for (const cw of finalCodewords) {
    for (let i = 7; i >= 0; i--) bitStream.push((cw >> i) & 1);
  }
  let bitPtr = 0;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!isFunc[r][c]) {
          mod[r][c] = bitPtr < bitStream.length ? bitStream[bitPtr++] : 0;
        }
      }
    }
    upward = !upward;
  }

  // Apply mask pattern 0 ((r + c) % 2 === 0) & check simple balance across masks 0,1,2,3
  let bestMask = 0;
  let bestPenalty = 1e9;
  for (let m = 0; m < 4; m++) {
    const maskFn =
      m === 0 ? (r, c) => (r + c) % 2 === 0 :
      m === 1 ? (r, _c) => r % 2 === 0 :
      m === 2 ? (_r, c) => c % 3 === 0 :
                (r, c) => (r + c) % 3 === 0;
    let dark = 0;
    let penalty = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      let prev = mod[r][0] ^ (!isFunc[r][0] && maskFn(r, 0) ? 1 : 0);
      dark += prev;
      for (let c = 1; c < size; c++) {
        const cur = mod[r][c] ^ (!isFunc[r][c] && maskFn(r, c) ? 1 : 0);
        dark += cur;
        if (cur === prev) {
          run++;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty++;
        } else {
          run = 1;
          prev = cur;
        }
      }
    }
    penalty += Math.abs(Math.round((dark * 100) / (size * size)) - 50) * 2;
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = m;
    }
  }

  const chosenMaskFn =
    bestMask === 0 ? (r, c) => (r + c) % 2 === 0 :
    bestMask === 1 ? (r, _c) => r % 2 === 0 :
    bestMask === 2 ? (_r, c) => c % 3 === 0 :
                     (r, c) => (r + c) % 3 === 0;

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunc[r][c] && chosenMaskFn(r, c)) {
        mod[r][c] ^= 1;
      }
    }
  }

  // Write format info (ECC L = 0b01)
  const fmt = computeFormatBits(0b01, bestMask);
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> i) & 1;
    if (i < 6) mod[8][i] = bit;
    else if (i < 8) mod[8][i + 1] = bit;
    else mod[8][size - 15 + i] = bit;

    if (i < 8) mod[size - 1 - i][8] = bit;
    else if (i === 8) mod[7][8] = bit;
    else mod[14 - i][8] = bit;
  }

  return mod;
}

export function createQrSvg(text, px = 176) {
  const mat = buildQrMatrix(text);
  const n = mat.length;
  const quiet = 3;
  const vb = n + quiet * 2;
  let paths = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mat[r][c]) paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${vb} ${vb}" shape-rendering="crispEdges" role="img" aria-label="QR Code for share link"><rect width="${vb}" height="${vb}" rx="2" fill="#ffffff"/><path d="${paths}" fill="#0b0e14"/></svg>`;
}
