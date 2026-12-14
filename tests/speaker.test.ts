import { test } from "node:test";
import assert from "node:assert/strict";
import { Speaker } from "../src/lib/audio/tts";

for (const mode of ["normal","empty","interrupted","throw","cancel"]) {
  test("Síntesis nativa simulada: "+mode, async t=>{
    let cancelled=0;
    class Voice {
      onstart=()=>{};
      onend=()=>{};
      onerror=(_event:{error:string})=>{};
    }
    const ss={
      getVoices:()=>[], resume:()=>{},cancel:()=>{cancelled++},
      speak(u:Voice){
        if(mode==="throw") throw new Error("blocked");
        if(mode==="empty") return u.onend();
        if(mode==="interrupted") return u.onerror({error:"interrupted"});
        u.onstart();
        if(mode==="normal") setTimeout(()=>u.onend(),100);
      },
    };
    Object.assign(globalThis,{window:{speechSynthesis:ss},SpeechSynthesisUtterance:Voice});
    t.after(()=>{Reflect.deleteProperty(globalThis,"window");Reflect.deleteProperty(globalThis,"SpeechSynthesisUtterance");});
    const speaker=new Speaker(()=>null);
    const pending=speaker.play("Hello","en",{rate:1,boost:1});
    if(mode==="cancel")speaker.stop();
    const res=await pending;
    assert.equal(res.ok,mode==="normal");
    assert.equal(speaker.busy,false);
    if(mode==="normal")assert.equal(cancelled,0);
  });
}
