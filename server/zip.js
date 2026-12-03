// ZIP32 store（不压缩）：UTF-8 文件名、CRC32、本地文件头与中央目录。
// 交付物全为小型文档，无需第三方依赖。
const table = Uint32Array.from({ length: 256 }, (_, number) => {
  let crc = number;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  return crc >>> 0;
});
export function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}
const U32_MAX = 0xffffffff;
function size32(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > U32_MAX) throw new Error('超出 ZIP32 大小限制');
}
function validateName(name) {
  if (typeof name !== 'string' || !name || name.startsWith('/') || name.includes('\\') ||
      name.includes(':') || name.includes('\0') || name.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new Error('非法 ZIP 文件名：' + name);
  }
}
export function createZip(files) {
  const entries = Object.entries(files);
  if (entries.length > 65535) throw new Error('超出 ZIP32 文件数限制');
  const localChunks = [], centralChunks = [];
  let offset = 0, centralSize = 0;
  for (const [name, value] of entries) {
    validateName(name);
    const filename = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    if (filename.length > 65535) throw new Error('ZIP 文件名过长');
    size32(data.length);
    size32(offset);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0x0021, 12); // 固定 DOS 日期：1980-01-01。
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    localChunks.push(local, filename, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
    centralChunks.push(central, filename);
    offset += local.length + filename.length + data.length;
    centralSize += central.length + filename.length;
  }
  size32(offset); size32(centralSize); size32(offset + centralSize + 22);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localChunks, ...centralChunks, end]);
}
