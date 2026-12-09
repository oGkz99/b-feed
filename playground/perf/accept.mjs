// 同じマシンで採った3回以上の中央値で、次期実装の性能合否を判定する。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [baselinePath, ...paths] = process.argv.slice(2);
assert(paths.length >= 3, 'node perf/accept.mjs 基準.json 改修後1.json 改修後2.json 改修後3.json');
const read = p => JSON.parse(readFileSync(p, 'utf8'));
const baseline = read(baselinePath), runs = paths.map(read);
const median = xs => [...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)];
const cpu = row => Object.values(row.cpu).reduce((sum,x)=>sum+x,0);
const get = (r, label, count) => r.rows.find(v=>v.label===label && v.count===count);
for (const run of runs) {
  for (const key of ['renderer','chromium','viewport','platform']) assert.deepEqual(run[key],baseline[key],key);
  for (const n of [100,500]) {
    assert.equal(get(run,'hidden',n).appFrames,0);
    assert(get(run,'hidden',n).imageRequests<=6, '非表示中の新規要求');
    assert(get(run,'hidden',n).probeP95ms-get(run,'blank',n).probeP95ms<=16.8,'非表示中の別タブ応答 '+n);
    assert(get(run,'visible',n).appFrames>0, '表示復帰');
    if(n===500) assert(get(run,'visible',n).appFps<=15.5,'500件の描画上限 '+n);
    if(n===500) assert(get(run,'minimalLoad',n).appFps<=10.5,'低負荷描画上限 '+n);
    assert(get(run,'visible',n).completedImages>=n, '合成画像の取得完了');
    assert(get(run,'visible',n).maxConcurrentImages<=4, '画像並列数 '+n);
    assert(Number.isFinite(get(run,'visible',n).firstFrameStartupMs) && get(run,'visible',n).firstFrameStartupMs<=1500,'初回操作可能までの時間 '+n);
    assert(get(run,'visible',n).appFrameStats.samples>=10 && get(run,'visible',n).appFrameStats.p95Ms<=150,'アプリフレームp95 '+n);
    assert(run.interactions.find(i=>i.count===n).opened===20,'クリックで開く');
  }
}
for (const n of [100,500]) {
  const previous=get(baseline,'visible',n);
  const delta=r=>cpu(get(r,'visible',n))-cpu(get(r,'blank',n));
  assert(median(runs.map(delta))<=0.75*delta(baseline),'ブラウザCPU増分 '+n);
  assert(median(runs.map(r=>r.interactions.find(i=>i.count===n).clickHandlerP95ms))<=25,'クリック応答 '+n);
  assert(median(runs.map(r=>get(r,'visible',n).drawCalls))<=previous.drawCalls+1,'描画回数 '+n);
}
assert(median(runs.map(r=>get(r,'minimalLoad',500).probeP95ms))<=get(baseline,'visible',500).probeP95ms+16.8,'低負荷モードの別タブp95');
console.log('次期性能基準に合格');
