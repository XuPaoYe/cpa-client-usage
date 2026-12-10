import { useId, type CSSProperties } from "react";
import { number, type Bucket, type Totals } from "./api";
import { allTotalsMissing, formatPercent, formatTokens, type TokenUnit } from "./format";
import { formatLatency } from "./UsageInsights";
import "./metrics.css";

import { MetricIcon } from "./MetricIcon";
function Spark({ values }: {values:(number|null)[]}) {
  const id=useId(), max=Math.max(0,...values.map(n=>n??0));
  const points=values.map((v,i)=> v==null ? null : [values.length===1 ? 51 : 4+94*i/(values.length-1), 36-(max ? 29*v/max : 0)]);
  const segments:number[][][]=[]; let run:number[][]=[];
  for(const p of points){if(p)run.push(p);else if(run.length){segments.push(run);run=[]}} if(run.length)segments.push(run);
  if(!segments.length)return null;
  return <svg className="mini spark" viewBox="0 0 102 43" aria-hidden="true"><defs><linearGradient id={id} x2="0" y2="1" gradientUnits="objectBoundingBox"><stop stopColor="currentColor" stopOpacity=".35"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/></linearGradient></defs>
    {segments.map((pts,i)=>{const path="M"+pts.map(p=>p.join(",")).join(" L"), last=pts[pts.length-1];return <g key={i}><path d={path+" L"+last[0]+",42 L"+pts[0][0]+",42 Z"} fill={`url(#${id})`}/><path d={path} fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinejoin="round" strokeLinecap="round"/>{(pts.length===1||i===segments.length-1)&&<circle cx={last[0]} cy={last[1]} r="2.7" fill="currentColor" stroke="var(--bg-primary)" strokeWidth="1.3"/>}</g>})}
  </svg>;
}
function SuccessRing({ rate }: {rate:number|null}){
  return <svg className="mini success-ring" viewBox="0 0 50 50" aria-hidden="true"><circle className="meter-track" cx="25" cy="25" r="18" />{rate!=null&&rate>0&&<circle cx="25" cy="25" r="18" pathLength="100" transform="rotate(-90 25 25)" stroke="currentColor" strokeDasharray={rate+" 100"} />}</svg>;
}
// The labeled scale follows the measured time; dial colors make no SLA claim.
function TimeDial({ms,limit}:{ms:number|null;limit:number}){
  const id=useId(),rad=Math.PI*(1-(ms??0)/limit);
  return <svg className="mini time-dial" viewBox="0 0 68 43" aria-hidden="true"><defs><linearGradient id={id}><stop stopColor="#10b981"/><stop offset=".67" stopColor="#38bdf8"/><stop offset="1" stopColor="#eab05e"/></linearGradient></defs><path d="M6 36a28 28 0 0 1 56 0" className="meter-track"/>{ms!=null&&<><path d="M6 36a28 28 0 0 1 56 0" pathLength="100" stroke={`url(#${id})`} strokeDasharray={100*ms/limit+" 100"} /><path d={`M34 36 L${34+23*Math.cos(rad)} ${36-23*Math.sin(rad)}`} className="dial-needle"/><circle cx="34" cy="36" r="2.8" fill="currentColor"/></>}</svg>;
}

export function MetricCards({totals:t,buckets,unit,loading,busy}:{totals?:Totals;buckets:Bucket[];unit:TokenUnit;loading:boolean;busy:boolean}){
  const missing=!!t&&allTotalsMissing(t.calls,t.total), totalSeries=buckets.map(b=>allTotalsMissing(b.Calls,b.Total)?null:b.Total);
  const valid=totalSeries.filter((v):v is number=>v!==null), rate=t?.calls?100*(t.calls-t.failures)/t.calls:null, ms=t?.avg_latency_ms??null;
  const scale=10**Math.floor(Math.log10(Math.max(1,ms??1))), limit=scale*([1,2,5,10].find(n=>scale*n>=(ms??0))??10);
  const hourly=buckets[0]?.at.includes("T"), period=hourly?"小时":"日";
  const cards=[
    {kind:"tokens",label:"已上报 Token",value:t&&!missing?formatTokens(t.total,unit):"—",badge:!missing&&valid.length&&t?.calls?`峰值 ${formatTokens(Math.max(...valid),unit)}`:"",sub:t&&!missing?number(t.total)+" Token"+(t.missing_usage||t.incomplete_usage?" · 部分未上报":""):missing?"当前记录均未上报总量":"",art:<Spark values={totalSeries}/>,icon:"trend"},
    {kind:"calls",label:"用量记录",value:t?number(t.calls):"—",badge:t?.calls&&buckets.length?period+"均 "+number(t.calls/buckets.length):"",sub:"含重试与附加模型用量",art:<Spark values={buckets.map(b=>b.Calls)}/>,icon:"rows"},
    {kind:"success",label:"记录成功率",value:t?formatPercent(t.calls-t.failures,t.calls):"—",badge:"按记录",sub:t?.calls?number(t.failures)+" 条失败":"暂无记录",art:<SuccessRing rate={rate}/>,icon:"pulse"},
    {kind:"latency",label:"平均耗时",value:ms!=null?formatLatency(ms):"—",badge:ms!=null?"0–"+formatLatency(limit):"",sub:"已上报耗时的记录",art:<TimeDial ms={ms} limit={limit}/>,icon:"clock"}
  ] as const;
  return <section className="kpis metric-cards" aria-label="用量概览" aria-busy={busy}>{cards.map(c=>{
    const parts=/^(.*?)(?:\s+(亿|K|M|ms|s)|(%))$/.exec(c.value);
    return <article key={c.kind} className={"metric-card metric-"+c.kind}>
      <div className="metric-top"><span>{c.label}</span>{!!c.badge&&!loading&&<span className="metric-tag"><MetricIcon kind={c.icon}/>{c.badge}</span>}</div>
      <div className="metric-main">{loading?<div className="loading-skeleton kpi-skeleton"/>:<div className="kpi-value metric-number" style={{"--digits":(parts?.[1]??c.value).length} as CSSProperties}>{parts?<>{parts[1]}<span className="metric-unit">{parts[2]?" ":""}{parts[2]??parts[3]}</span></>:c.value}</div>}
      <div className="metric-foot">{loading?"":c.sub}</div>{!loading&&<div className="metric-art">{c.art}</div>}</div></article>
  })}</section>;
}
