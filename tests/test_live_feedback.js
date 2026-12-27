const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const draw = [];
const drawing = {
  save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
  stroke() { draw.push(this.strokeStyle); }, drawImage() {},
  getImageData(x, y, width, height) { return {data: new Uint8Array(width * height * 4)}; }
};
const elements = {};
const video = { videoWidth: 1080, videoHeight: 1920, play: async () => {}, requestVideoFrameCallback(cb) { callbacks.push(cb); } };
const callbacks = [];
function element(id) {
  if (id === '#liveVideo') return video;
  return elements[id] ||= { textContent: '', style: {}, files: [], width: 960, height: 540, getContext() { return drawing; }, append() {} };
}
let decodeOk = false;
const widths = [];
const points = [{x:10,y:10}, {x:900,y:10}, {x:900,y:500}, {x:10,y:500}];
class Decoder {
  constructor() { this.have = 0; }
  add() { this.have++; return true; }
  complete() { return false; }
}
const context = {
  document: { querySelector: element, createElement: () => ({width:0,height:0,getContext:()=>drawing}) },
  navigator: { mediaDevices: { getUserMedia: async () => ({getVideoTracks:()=>[], getTracks:()=>[]}) } },
  VTLocate: { locateVd04: () => ({points}) },
  VTProtocol: { FountainDecoder: Decoder, decodeVd04Frame(data, width) {
    widths.push(width);
    return decodeOk ? {ok:true, header:{session:1,k:5,symbolSize:20,fileSize:100,name:'test.bin',hash:'hash',esi:0,payload:new Uint8Array(20),flags:0}} : {ok:false};
  } },
  VTLegacy: {clearSession(){}, locate(){throw Error('legacy fallback should not run after detecting rectangular markers');}},
  console, Uint8Array, Date, Math, Promise, performance: {now:()=>1}, setTimeout, clearTimeout
};
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../app/src/main/assets/scan.js'), 'utf8'), context);

(async () => {
  await element('#liveStart').onclick();
  await callbacks.shift()(0, {presentedFrames:1});
  assert.equal(draw.at(-1), '#e0b15a', 'unread markers should show an amber outline');
  assert.match(element('#status').textContent, /Метки найдены/);
  assert.match(element('#status').textContent, /принято 0/);
  assert.equal(widths[0], 1080, 'full camera resolution should be decoded first');
  decodeOk = true;
  await callbacks.shift()(0, {presentedFrames:2});
  assert.equal(draw.at(-1), '#7dcea0', 'validated packet should show a green outline');
  assert.match(element('#status').textContent, /Собрано 1 из 5/);
  assert.equal(element('#bar').style.width, '20%');
  console.log('Live feedback and high-resolution first: PASS (simulated DOM)');
})().catch(error => { console.error(error); process.exit(1); });
