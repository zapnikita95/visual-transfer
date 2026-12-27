const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const width = 800, height = 450;
const rgba = new Uint8Array(width * height * 4).fill(255);
function rect(x0, y0, w, h, color) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    const at = (y * width + x) * 4;
    rgba[at] = rgba[at + 1] = rgba[at + 2] = color;
  }
}
// Four corners and a misleading hollow feature inside the data region.
rect(55, 20, 22, 22, 0); rect(59, 24, 14, 14, 255); rect(63, 28, 6, 6, 0);
rect(725, 22, 18, 18, 0);
rect(725, 410, 18, 18, 0); // hollow detail may disappear after sampling
rect(58, 411, 16, 16, 0);
rect(210, 45, 17, 10, 0); rect(217, 48, 3, 3, 255);
const ctx = {Uint8Array, Int32Array, Math}; ctx.globalThis = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../app/src/main/assets/locate.js'), 'utf8'), ctx);
const result = ctx.VTLocate.locateVd04(rgba, width, height);
assert(result.points, 'markers should be found');
assert(Math.abs(result.points[2].x - 734) < 2 && Math.abs(result.points[2].y - 419) < 2,
       `selected false fourth corner: ${JSON.stringify(result.points)}`);
console.log('Corner geometry rejects false hollow marker: PASS');
