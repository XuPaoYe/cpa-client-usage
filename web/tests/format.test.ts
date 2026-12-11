import test from 'node:test';
import assert from 'node:assert/strict';
import {allTotalsMissing, formatPercent, formatTokens, usagePeriod} from '../src/format';
import {resolveDropdownStyle} from '../src/components/ui/selectPosition';

test('Token display uses M and Chinese 亿 without changing accounting values',()=>{
  assert.equal(formatTokens(12_345_678),'12.35 M');
  assert.equal(formatTokens(126_000_000),'1.26 亿');
  assert.equal(formatTokens(126_000_000,'million'),'126 M');
  assert.equal(formatTokens(126_000_000,'yi'),'1.26 亿');
  assert.equal(formatTokens(126_000_000,'full'),'126,000,000');
  assert.equal(formatTokens(470,'million'),'0.00047 M');
  assert.equal(formatTokens(1,'yi'),'0.00000001 亿');
  assert.equal(formatTokens(0),'0');
  assert.equal(formatTokens(-1),'—');
});

test('official CPAMC dropdown stays inside a small viewport and opens upwards near bottom',()=>{
  const down=resolveDropdownStyle({left:20,right:320,top:100,bottom:140,width:300},680,800);
  assert.equal(down.left,20);assert.equal(down.top,146);assert.equal(down.width,300);
  const up=resolveDropdownStyle({left:600,right:800,top:690,bottom:730,width:200},680,760);
  assert.equal(up.bottom,76);assert.equal(up.left,472);assert.equal(up.maxHeight,240);
});

test('small fractions and missing totals stay distinguishable from exact endpoints', () => {
  assert.equal(formatPercent(0, 0), '—');
  assert.equal(formatPercent(0, 4000), '0.0%');
  assert.equal(formatPercent(1, 4000), '<0.1%');
  assert.equal(formatPercent(3999, 4000), '>99.9%');
  assert.equal(formatPercent(4000, 4000), '100.0%');
  assert.equal(formatPercent(5, 6), '83.3%');
  assert.equal(allTotalsMissing(2, 0), true);
  assert.equal(allTotalsMissing(3, 150), false);
  assert.equal(allTotalsMissing(0, 0), false);
});

test('usage period labels distinguish presets from historical calendar ranges',()=>{
  const today = '2026-12-11';
  for(const [start,end,label] of [
    [today,today,'今日累计'],['2026-12-05',today,'近 7 天累计'],['2026-11-12',today,'近 30 天累计'],
    ['2026-12-01','2026-12-10','12月1日至10日累计'],['2026-12-01','2026-12-01','12月1日累计'],
    ['2026-11-30','2026-12-02','11月30日至12月2日累计'],
    ['2025-12-31','2026-01-01','2025年12月31日至2026年1月1日累计']
  ]) assert.equal(usagePeriod(start,end,today),label);
  assert.equal(usagePeriod(null,null,today),'');
});
