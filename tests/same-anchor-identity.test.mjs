import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFindings, hasCompleteFindingDiagnostics } from '../src/reviewer.mjs';
import { distinctFindings } from '../src/finding-identity.mjs';
import { analyzePullRequest } from '../src/pipeline.mjs';
import { analyzePullRequestStep } from '../src/incremental-review.mjs';

const headSha='a'.repeat(40);
const file={filename:'src/order.ts',status:'modified',additions:1,deletions:1,changes:2,
  patch:'@@ -1 +1 @@\n-old();\n+new();'};
const a={path:file.filename,line:1,side:'RIGHT',severity:'high',category:'security',
  title:'Missing authorization',body:'Synthetic authorization regression.',confidence:.94};
const b={...a,category:'correctness',title:'Missing idempotency'};
const stats=(raw,accepted,filtered)=>({modelSuggestions:raw,acceptedFindings:accepted,filteredFindings:filtered});
const cases=[
  ['single',[a],1,true],
  ['independent causes at same anchor',[a,b],2,true],
  ['same title different category',[a,{...a,category:'correctness'}],2,true],
  ['opposite sides',[a,{...a,side:'LEFT'}],2,true],
  ['exact duplicates',[a,a],1,false],
  ['normalized duplicates',[a,{...a,title:'  MISSING   AUTHORIZATION ',category:' SECURITY '}],1,false],
  ['invalid anchor',[a,{...b,line:99}],1,false],
  ['highest severity duplicate',[{...a,severity:'low'},{...a,severity:'critical'}],1,false,'critical'],
  ['same category different title',[a,{...a,title:'Missing audit'}],2,true],
  ['default side equivalent',[a,{...a,side:undefined}],1,false]
];
for(const [name,raw,count,complete,severity] of cases){
  test('finding identity: '+name,()=>{
    const actual=validateFindings(raw,[file]);
    assert.equal(actual.length,count);
    assert.equal(hasCompleteFindingDiagnostics(stats(raw.length,actual.length,raw.length-actual.length),actual),complete);
    if(severity)assert.equal(actual[0].severity,severity);
  });
}
test('cross-batch aggregation retains independent causes, opposite sides, and collapses normalized repeats',()=>{
  const left={...a,side:'LEFT'};
  assert.deepEqual(distinctFindings([a,b,left,{...a,title:' MISSING  AUTHORIZATION ',severity:'low'}]),[a,b,left]);
  assert.deepEqual(distinctFindings([a,b,left],2),[a,b]);
});
function fixture(raw){
  let checkpoint=null,calls=0;const posts=[];
  const deps={
    installationToken:async()=> 'fixture',
    githubApi:async()=>({head:{sha:headSha},state:'open',draft:false,changed_files:1}),
    changedFiles:async()=>[file],
    reserveModelCalls:async()=>true,
    reviewWithAI:async()=>{calls++;return {summary:'Synthetic response',findings:raw,diagnostics:stats(raw.length,raw.length,0)};},
    postReview:async value=>{posts.push(value);return 'inline';},
    loadProgress:async()=>checkpoint,
    initProgress:async({planHash,totalBatches})=>{
      checkpoint={plan_hash:planHash,total_batches:totalBatches,completed_batches:0,results_json:'[]'};return true;
    },
    saveProgress:async({completedBatches,results})=>{
      checkpoint={...checkpoint,completed_batches:completedBatches,results_json:JSON.stringify(results)};return true;
    }
  };
  return {deps,posts,calls:()=>calls};
}
const target={reviewId:1,repository:'sandbox/sample',number:4,headSha,installationId:123,postMode:'fallback'};
for(const [name,run] of [['legacy',analyzePullRequest],['staged',analyzePullRequestStep]]){
  test(name+' preserves independent same-line findings and blocks approval',async()=>{
    const f=fixture([a,b]);
    const actual=await run(target,f.deps);
    assert.equal(actual.status,'completed');
    assert.equal(actual.findings.length,2);
    assert.equal(f.calls(),1);
    assert.equal(f.posts.length,1);
    assert.equal(f.posts[0].approval,false);
    assert.deepEqual(f.posts[0].findings.map(x=>x.title),[a.title,b.title]);
  });
  test(name+' still refuses a filtered duplicate or invalid suggestion',async()=>{
    for(const raw of [[a,a],[a,{...b,line:99}]]){
      const f=fixture(raw);
      const actual=await run(target,f.deps);
      assert.equal(actual.status,'partial');
      assert.equal(f.calls(),1);
      assert.equal(f.posts.length,0);
    }
  });
}
test('staged completed checkpoint preserves both causes without replay',async()=>{
  const f=fixture([a,b]);
  const input={...target,postMode:'dry-run'};
  const first=await analyzePullRequestStep(input,f.deps);
  const second=await analyzePullRequestStep(input,f.deps);
  assert.equal(first.status,'completed');
  assert.equal(second.status,'completed');
  assert.deepEqual(second.findings.map(x=>x.title),[a.title,b.title]);
  assert.equal(f.calls(),1);
  assert.equal(f.posts.length,0);
});
