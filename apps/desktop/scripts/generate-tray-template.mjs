import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const outputDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../build');
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function png(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rgba)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function render(size) {
  const supersampling = 4;
  const scale = (size / 16) * supersampling;
  const workingSize = size * supersampling;
  const pixels = new Uint8Array(workingSize * workingSize * 4);
  const setBlack = (x, y) => {
    if (x < 0 || y < 0 || x >= workingSize || y >= workingSize) return;
    pixels[(y * workingSize + x) * 4 + 3] = 255;
  };

  function strokeSegment(ax, ay, bx, by, width) {
    const x1 = ax * scale;
    const y1 = ay * scale;
    const x2 = bx * scale;
    const y2 = by * scale;
    const radius = (width * scale) / 2;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;
    for (
      let y = Math.floor(Math.min(y1, y2) - radius - 1);
      y <= Math.ceil(Math.max(y1, y2) + radius + 1);
      y += 1
    )
      for (
        let x = Math.floor(Math.min(x1, x2) - radius - 1);
        x <= Math.ceil(Math.max(x1, x2) + radius + 1);
        x += 1
      ) {
        const position = Math.max(
          0,
          Math.min(1, ((x + 0.5 - x1) * dx + (y + 0.5 - y1) * dy) / lengthSquared),
        );
        const closestX = x1 + position * dx;
        const closestY = y1 + position * dy;
        if ((x + 0.5 - closestX) ** 2 + (y + 0.5 - closestY) ** 2 <= radius ** 2) setBlack(x, y);
      }
  }

  const center = 8;
  const radius = 5.25;
  const edgeWidth = 1.4;
  const centerX = center * scale;
  const centerY = center * scale;
  const circleRadius = radius * scale;
  const circleStroke = (edgeWidth * scale) / 2;
  for (
    let y = Math.floor(centerY - circleRadius - circleStroke - 1);
    y <= Math.ceil(centerY + circleRadius + circleStroke + 1);
    y += 1
  )
    for (
      let x = Math.floor(centerX - circleRadius - circleStroke - 1);
      x <= Math.ceil(centerX + circleRadius + circleStroke + 1);
      x += 1
    ) {
      const distance = Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY);
      if (Math.abs(distance - circleRadius) <= circleStroke) setBlack(x, y);
    }

  strokeSegment(center, center, center, 4.5, 1.35);
  strokeSegment(center, center, 10.3, 9.2, 1.35);

  const rgba = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    rgba[rowStart] = 0;
    for (let x = 0; x < size; x += 1) {
      let alpha = 0;
      for (let sy = 0; sy < supersampling; sy += 1)
        for (let sx = 0; sx < supersampling; sx += 1)
          alpha +=
            pixels[((y * supersampling + sy) * workingSize + x * supersampling + sx) * 4 + 3];
      const offset = rowStart + 1 + x * 4;
      rgba[offset] = 0;
      rgba[offset + 1] = 0;
      rgba[offset + 2] = 0;
      rgba[offset + 3] = Math.round(alpha / (supersampling * supersampling));
    }
  }
  return png(size, rgba);
}

await Promise.all([
  writeFile(path.join(outputDirectory, 'tray-icon-template.png'), render(16)),
  writeFile(path.join(outputDirectory, 'tray-icon-template@2x.png'), render(32)),
]);
