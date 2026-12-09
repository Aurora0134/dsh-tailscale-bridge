/**
 * QR Code symbol generation (ISO/IEC 18004), byte mode, error-correction
 * levels L and M, versions 1 to 9.
 *
 * The Host builds the matrix once per state read and hands it to the page as
 * plain bits, so the browser half needs no encoder: it only paints squares.
 * Keeping the algorithm here also makes it testable in Node without a DOM.
 *
 * Scope is deliberately narrow. A bridge URL is well under 200 bytes, so the
 * widest supported symbol (version 9 at level L holds 230 data bytes) is
 * ample; larger inputs throw rather than silently truncating.
 *
 * @module dsh-tailscale-bridge/qr
 */

/** Format-information code of each supported error-correction level. */
const EC_BITS = { L: 1, M: 0 }

/**
 * Reed-Solomon block layout per version and level:
 * `[ecCodewordsPerBlock, group1Blocks, group1DataCodewords, group2Blocks, group2DataCodewords]`.
 */
const BLOCKS = {
  L: {
    1: [7, 1, 19, 0, 0],
    2: [10, 1, 34, 0, 0],
    3: [15, 1, 55, 0, 0],
    4: [20, 1, 80, 0, 0],
    5: [26, 1, 108, 0, 0],
    6: [18, 2, 68, 0, 0],
    7: [20, 2, 78, 0, 0],
    8: [24, 2, 97, 0, 0],
    9: [30, 2, 116, 0, 0],
  },
  M: {
    1: [10, 1, 16, 0, 0],
    2: [16, 1, 28, 0, 0],
    3: [26, 1, 44, 0, 0],
    4: [18, 2, 32, 0, 0],
    5: [24, 2, 43, 0, 0],
    6: [16, 4, 27, 0, 0],
    7: [18, 4, 31, 0, 0],
    8: [22, 2, 38, 2, 39],
    9: [22, 3, 36, 2, 37],
  },
}

/** Alignment-pattern centre coordinates per version (empty for version 1). */
const ALIGNMENT = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
}

/** Largest supported version. */
const MAX_VERSION = 9

/** Exponentiation and logarithm tables over GF(2^8) with primitive 0x11D. */
const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
}

/**
 * Multiply two field elements.
 * @param {number} a - first factor.
 * @param {number} b - second factor.
 * @returns {number} the product in GF(2^8).
 */
function mul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]
}

/**
 * Generator polynomial of the given degree, highest power first.
 * @param {number} degree - number of error-correction codewords.
 * @returns {number[]} coefficients, leading 1 included.
 */
function generatorPoly(degree) {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= mul(poly[j], EXP[i])
    }
    poly = next
  }
  return poly
}

/**
 * Remainder of the data polynomial divided by the generator.
 * @param {number[]} data - data codewords.
 * @param {number[]} generator - generator polynomial.
 * @returns {number[]} error-correction codewords.
 */
function rsRemainder(data, generator) {
  const result = new Array(generator.length - 1).fill(0)
  for (const byte of data) {
    const factor = byte ^ result[0]
    result.shift()
    result.push(0)
    for (let i = 0; i < result.length; i++) result[i] ^= mul(generator[i + 1], factor)
  }
  return result
}

/**
 * Pick the smallest version whose data capacity fits the payload.
 * @param {number} byteLength - payload length in bytes.
 * @param {'L' | 'M'} ecLevel - error-correction level.
 * @returns {number} the version.
 */
function pickVersion(byteLength, ecLevel) {
  for (let version = 1; version <= MAX_VERSION; version++) {
    const [ecPerBlock, group1, group1Data, group2, group2Data] = BLOCKS[ecLevel][version]
    void ecPerBlock
    const capacity = group1 * group1Data + group2 * group2Data - 2
    if (byteLength <= capacity) return version
  }
  throw new Error(`qr: payload of ${byteLength} bytes exceeds the supported capacity`)
}

/**
 * Encode the payload as data codewords, interleaved with error correction.
 * @param {Uint8Array} bytes - UTF-8 payload.
 * @param {number} version - chosen symbol version.
 * @param {'L' | 'M'} ecLevel - error-correction level.
 * @returns {number[]} the final codeword sequence.
 */
function buildCodewords(bytes, version, ecLevel) {
  const [ecPerBlock, group1, group1Data, group2, group2Data] = BLOCKS[ecLevel][version]
  const dataCapacity = group1 * group1Data + group2 * group2Data

  const bits = []
  const push = (value, width) => {
    for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  push(0b0100, 4)
  push(bytes.length, 8)
  for (const byte of bytes) push(byte, 8)

  const capacityBits = dataCapacity * 8
  for (let i = 0; i < 4 && bits.length < capacityBits; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    data.push(byte)
  }
  for (let pad = 0xec; data.length < dataCapacity; pad ^= 0xec ^ 0x11) data.push(pad)

  const generator = generatorPoly(ecPerBlock)
  const dataBlocks = []
  const ecBlocks = []
  let at = 0
  for (let i = 0; i < group1 + group2; i++) {
    const size = i < group1 ? group1Data : group2Data
    const block = data.slice(at, at + size)
    at += size
    dataBlocks.push(block)
    ecBlocks.push(rsRemainder(block, generator))
  }

  const out = []
  const widest = Math.max(group1Data, group2Data)
  for (let i = 0; i < widest; i++) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i])
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of ecBlocks) out.push(block[i])
  }
  return out
}

/**
 * Build the empty module grid and mark every function pattern.
 * @param {number} version - symbol version.
 * @returns {{ size: number, modules: boolean[][], reserved: boolean[][] }} the grid.
 */
function createGrid(version) {
  const size = version * 4 + 17
  const modules = Array.from({ length: size }, () => new Array(size).fill(false))
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false))
  const set = (x, y, dark) => {
    modules[y][x] = dark
    reserved[y][x] = true
  }

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }

  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx
        const y = cy + dy
        if (x < 0 || y < 0 || x >= size || y >= size) continue
        const ring = Math.max(Math.abs(dx), Math.abs(dy))
        set(x, y, ring !== 2 && ring !== 4)
      }
    }
  }
  finder(3, 3)
  finder(size - 4, 3)
  finder(3, size - 4)

  const centres = ALIGNMENT[version]
  for (const cy of centres) {
    for (const cx of centres) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
      }
    }
  }

  // Reserve both format-information strips. Row 6 and column 6 are the timing
  // pattern and belong to neither strip, so they are left as drawn above.
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      set(8, i, false)
      set(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) {
    set(size - 1 - i, 8, false)
    set(8, size - 1 - i, false)
  }
  set(8, size - 8, true)

  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      set(a, b, false)
      set(b, a, false)
    }
  }
  return { size, modules, reserved }
}

/**
 * Place the codeword bits in the zigzag order, skipping function modules.
 * @param {boolean[][]} modules - grid, mutated in place.
 * @param {boolean[][]} reserved - function-module mask.
 * @param {number[]} codewords - final codeword sequence.
 */
function placeData(modules, reserved, codewords) {
  const size = modules.length
  let bit = 0
  const total = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        if (reserved[y][x]) continue
        if (bit < total) {
          modules[y][x] = ((codewords[bit >>> 3] >>> (7 - (bit & 7))) & 1) === 1
          bit++
        }
      }
    }
  }
}

/**
 * Whether the mask inverts the module at this coordinate.
 * @param {number} mask - mask pattern 0 to 7.
 * @param {number} x - column.
 * @param {number} y - row.
 * @returns {boolean} true when the module flips.
 */
function maskAt(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0
    case 1: return y % 2 === 0
    case 2: return x % 3 === 0
    case 3: return (x + y) % 3 === 0
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
  }
}

/**
 * Draw both copies of the format information for one mask.
 * @param {boolean[][]} modules - grid, mutated in place.
 * @param {'L' | 'M'} ecLevel - error-correction level.
 * @param {number} mask - chosen mask.
 */
function drawFormat(modules, ecLevel, mask) {
  const size = modules.length
  const data = (EC_BITS[ecLevel] << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  const bits = ((data << 10) | rem) ^ 0x5412
  const bitAt = (index) => ((bits >>> index) & 1) === 1

  for (let i = 0; i <= 5; i++) modules[i][8] = bitAt(i)
  modules[7][8] = bitAt(6)
  modules[8][8] = bitAt(7)
  modules[8][7] = bitAt(8)
  for (let i = 9; i < 15; i++) modules[8][14 - i] = bitAt(i)

  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = bitAt(i)
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = bitAt(i)
  modules[size - 8][8] = true
}

/**
 * Draw the version information block (versions 7 and above).
 * @param {boolean[][]} modules - grid, mutated in place.
 * @param {number} version - symbol version.
 */
function drawVersion(modules, version) {
  if (version < 7) return
  const size = modules.length
  let rem = version
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  const bits = (version << 12) | rem
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1
    const a = size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    modules[b][a] = dark
    modules[a][b] = dark
  }
}

/**
 * Penalty score of one masked symbol, lower is better.
 * @param {boolean[][]} modules - masked grid.
 * @returns {number} the total penalty.
 */
function penalty(modules) {
  const size = modules.length
  let score = 0

  const runScore = (line) => {
    let total = 0
    let run = 1
    for (let i = 1; i < line.length; i++) {
      if (line[i] === line[i - 1]) run++
      else {
        if (run >= 5) total += 3 + (run - 5)
        run = 1
      }
    }
    if (run >= 5) total += 3 + (run - 5)
    return total
  }

  for (let y = 0; y < size; y++) score += runScore(modules[y])
  for (let x = 0; x < size; x++) score += runScore(modules.map((row) => row[x]))

  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const dark = modules[y][x]
      if (dark === modules[y][x + 1] && dark === modules[y + 1][x] && dark === modules[y + 1][x + 1]) score += 3
    }
  }

  const finderLike = [true, false, true, true, true, false, true]
  const matchesAt = (get, start) => {
    for (let i = 0; i < 7; i++) if (get(start + i) !== finderLike[i]) return false
    return true
  }
  const clearAt = (get, start, length) => {
    for (let i = 0; i < length; i++) {
      const index = start + i
      if (index < 0 || index >= size) continue
      if (get(index)) return false
    }
    return true
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x <= size - 7; x++) {
      const get = (i) => modules[y][i]
      if (matchesAt(get, x) && (clearAt(get, x - 4, 4) || clearAt(get, x + 7, 4))) score += 40
    }
  }
  for (let x = 0; x < size; x++) {
    for (let y = 0; y <= size - 7; y++) {
      const get = (i) => modules[i][x]
      if (matchesAt(get, y) && (clearAt(get, y - 4, 4) || clearAt(get, y + 7, 4))) score += 40
    }
  }

  let dark = 0
  for (const row of modules) for (const cell of row) if (cell) dark++
  const percent = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(percent - 50) / 5) * 10
  return score
}

/**
 * Build one QR symbol for the payload.
 * @param {string} text - payload to encode.
 * @param {{ ecLevel?: 'L' | 'M' }} [options] - error-correction level, M by default.
 * @returns {{ version: number, size: number, modules: boolean[][] }} the symbol; `modules[y][x]` is dark when true.
 */
export function qrModules(text, options = {}) {
  const ecLevel = options.ecLevel ?? 'M'
  if (!(ecLevel in BLOCKS)) throw new Error(`qr: unsupported error-correction level ${String(ecLevel)}`)
  const bytes = new TextEncoder().encode(text)
  const version = pickVersion(bytes.length, ecLevel)
  const codewords = buildCodewords(bytes, version, ecLevel)

  const { size, modules, reserved } = createGrid(version)
  placeData(modules, reserved, codewords)

  let best
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row) => row.slice())
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!reserved[y][x] && maskAt(mask, x, y)) candidate[y][x] = !candidate[y][x]
      }
    }
    drawFormat(candidate, ecLevel, mask)
    drawVersion(candidate, version)
    const score = penalty(candidate)
    if (score < bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return { version, size, modules: best }
}

/**
 * Render one symbol as an SVG path of unit squares, without the quiet zone.
 * @param {boolean[][]} modules - symbol modules.
 * @returns {string} the `d` attribute value.
 */
export function modulesToPath(modules) {
  const parts = []
  for (let y = 0; y < modules.length; y++) {
    for (let x = 0; x < modules.length; x++) {
      if (modules[y][x]) parts.push(`M${x} ${y}h1v1h-1z`)
    }
  }
  return parts.join('')
}
