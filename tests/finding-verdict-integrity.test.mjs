import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePullRequest } from '../src/pipeline.mjs';
import { analyzePullRequestStep } from '../src/incremental-review.mjs';

const sha='a'.repeat(40);
const target={reviewId:1,repository:'sandbox/sample',number:4,headSha:sha,installationId:123,postMode:'fallback'};
const file={filename:'src/checkout.ts',status:'modified',patch:'@@ -10,1 +10,2 @@\n old\n+new();'};
const finding={path:file.filename,line:11,side:'RIGHT',severity:'critical',category:'security',title:'Fixture',body:'Synthetic finding for a regression test.',confidence:.95};
const stats=(raw,accepted,filtered)=>({modelSuggestions:raw,acceptedFindings:accepted,filteredFindings:filtered});
const report=(findings,diagnostics)=>({summary:'Synthetic provider response',findings,diagnostics});
const cases=[
  ['genuinely empty',report([],stats(0,0,0)),'completed',true],
  ['valid critical finding',report([finding],stats(1,1,0)),'completed',false],
  ['provider filtered critical suggestion',report([],stats(1,0,1)),'partial',false],
  ['invalid anchor on second validation',report([{...finding,line:99}],stats(1,1,0)),'partial',false],
  ['invalid path on second validation',report([{...finding,path:'src/other.ts'}],stats(1,1,0)),'partial',false],
  ['low confidence on second validation',report([{...finding,confidence:.74}],stats(1,1,0)),'partial',false],
  ['mixed valid and filtered',report([finding],stats(2,1,1)),'partial',false],
  ['missing diagnostics',report([],undefined),'partial',false],
  ['inconsistent counts',report([],stats(2,0,0)),'partial',false],
  ['accepted count differs from result',report([],stats(1,1,0)),'partial',false],
  ['duplicate suggestions filtered',report([finding],stats(2,1,1)),'partial',false],
];
function fixture(response){
  let checkpoint=null,calls=0,posts=[];
  const deps={
    installationToken:async()=> 'fixture',
    githubApi:async()=>({head:{sha},state:'open',draft:false,changed_files:1}),
    changedFiles:async()=>[file],
    reserveModelCalls:async()=>true,
    reviewWithAI:async()=>{calls++;return response;},
    postReview:async value=>{posts.push(value);return 'inline';},
    loadProgress:async()=>checkpoint,
    initProgress:async({planHash,totalBatches})=>{
      checkpoint={plan_hash:planHash,total_batches:totalBatches,completed_batches:0,results_json:'[]'};return true;
    },
    saveProgress:async({completedBatches,results})=>{
      checkpoint={...checkpoint,completed_batches:completedBatches,results_json:JSON.stringify(results)};return true;
    }
  };
  return {deps,posts,calls:()=>calls,checkpoint:()=>checkpoint,replaceCheckpoint:v=>{checkpoint=v;}};
}
for(const [pipeline,run] of [['legacy',analyzePullRequest],['staged',analyzePullRequestStep]]){
  for(const [name,response,status,approval] of cases){
    test(pipeline+' verdict integrity: '+name,async()=>{
      const f=fixture(response);
      const result=await run(target,f.deps);
      assert.equal(result.status,status);
      assert.equal(f.calls(),1);
      assert.equal(f.posts.length,status==='partial'?0:1);
      if(status==='completed')assert.equal(f.posts[0].approval,approval);
      else {assert.equal(result.posted,0);assert.match(result.summary,/no complete verdict or approval/);}
    });
  }
}
for(const [name,modify] of [
  ['missing saved diagnostics',r=>{delete r.diagnostics;}],
  ['filtered saved suggestion',r=>{r.diagnostics=stats(1,0,1);}],
  ['invalid saved anchor',r=>{r.findings=[{...finding,line:99}];r.diagnostics=stats(1,1,0);}]
]){
  test('staged resume blocks '+name+' without replay',async()=>{
    const f=fixture(report([],stats(0,0,0)));
    await analyzePullRequestStep({...target,postMode:'dry-run'},f.deps);
    const checkpoint=f.checkpoint();
    const results=JSON.parse(checkpoint.results_json);modify(results[0]);
    f.replaceCheckpoint({...checkpoint,results_json:JSON.stringify(results)});
    const result=await analyzePullRequestStep({...target,postMode:'dry-run'},f.deps);
    assert.equal(result.status,'partial');assert.equal(result.posted,0);
    assert.equal(f.calls(),1);assert.equal(f.posts.length,0);
  });
}
