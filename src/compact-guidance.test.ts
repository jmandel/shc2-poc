import { test, expect } from "bun:test";
import { compactGuidance } from "./compact-guidance.ts";

test("compactness hints are advisory and preserve extra content", () => {
  const source = {type:"collection", entry: [{resource:{
    code:{coding:Array.from({length:10}, (_,code)=>({code:String(code)}))},
    section:[{text:{div:"é".repeat(512), status:"additional"}}],
  }}]};
  const before = JSON.stringify(source);
  const hints = compactGuidance(source);
  expect(hints.map(h=>h.id)).toEqual(["coding","narrative"]);
  expect(hints[1]!.message).toContain("1024");
  expect(JSON.stringify(source)).toBe(before);
});
test("warn on repeated direction changes only for unsigned collections", () => {
  const entry = Array.from({length:28}, (_,i)=>({resource:{effectiveDateTime:"2026-01-"+String(i+1).padStart(2,"0")}}));
  const source = {type:"collection",entry};
  expect(compactGuidance(source)).toEqual([]);
  entry.reverse();
  expect(compactGuidance(source)).toEqual([]);
  entry.forEach((_,i)=>{if(i%2) entry[i]=entry[0]!;});
  expect(compactGuidance(source).map(h=>h.id)).toEqual(["ordering"]);
  expect(compactGuidance({...source,type:"document"})).toEqual([]);
  expect(compactGuidance({...source,signature:{}})).toEqual([]);
});
