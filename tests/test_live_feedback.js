const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const draw = [];
const cameraEvents = [];
const diagnosticEvents = [];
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
let captures=0;
drawing.drawImage=()=>{ captures++; };
const hints = [];
const points = [{x:10,y:10}, {x:900,y:10}, {x:900,y:500}, {x:10,y:500}];
class Decoder {
  constructor() { this.have = 0; }
  add() { this.have++; return true; }
  complete() { return false; }
}
const context = {
  document: { querySelector: element, createElement: () => ({width:0,height:0,getContext:()=>drawing}) },
  navigator: { mediaDevices: { getUserMedia: async () => { cameraEvents.push('web-open'); return {getVideoTracks:()=>[], getTracks:()=>[{stop(){cameraEvents.push('web-stop');}}]}; } } },
  AndroidBridge: {startNative(){cameraEvents.push('native-open');}, stopNative(){cameraEvents.push('native-stop');}, diagnostic(...args){diagnosticEvents.push(args);}},
  VTLocate: { locateVd04: () => ({points}) },
  VTProtocol: { FountainDecoder: Decoder, decodeVd04Frame(data, width, height, points, colors, hint) {
    widths.push(width);
    hints.push(hint);
    return decodeOk ? {ok:true, alignment:{profile:4,dx:-.5,dy:0}, header:{session:1,k:5,symbolSize:20,fileSize:100,name:'test.bin',hash:'hash',esi:0,payload:new Uint8Array(20),flags:0}} : {ok:false};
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
  assert.match(element('#status').textContent, /Принято частей: 0/);
  assert.equal(captures,1,'locator and payload must share a single exposure');
  assert.equal(widths[0], 1080, 'full camera resolution should be decoded first');
  assert(diagnosticEvents.some(event => event[0] === 'scan' && event[1] === 1 && event[2] === 1 && event[4] === 0), 'diagnostics should record detection without a valid packet');
  decodeOk = true;
  await callbacks.shift()(0, {presentedFrames:2});
  assert.equal(draw.at(-1), '#7dcea0', 'validated packet should show a green outline');
  assert.match(element('#status').textContent, /Собрано 1 из 5/);
  assert.equal(element('#bar').style.width, '20%');
  await callbacks.shift()(0, {presentedFrames:3});
  assert.equal(hints.at(-1).profile, 4, 'validated alignment should be reused for the next frame');
  assert.equal(hints.at(-1).dx, -.5);
  assert.equal(hints.at(-1).locked, true);
  decodeOk=false;
  for(let id=4;id<=10;id++) await callbacks.shift()(0,{presentedFrames:id});
  assert.equal(hints.at(-1),null,'unlock after six failed exposures');
  assert.equal(captures,10);
  await element('#nativeStart').onclick();
  await element('#liveStart').onclick();
  assert.deepEqual(cameraEvents, ['web-open', 'web-stop', 'native-open', 'native-stop', 'web-open']);
  console.log('Live feedback and high-resolution first: PASS (simulated DOM)');
})().catch(error => { console.error(error); process.exit(1); });
