import test from 'node:test';
import assert from 'node:assert/strict';
import {planReviewBatches,addedLines,removedLines,validateFindings} from '../src/reviewer.mjs';
import {postReview,changedFiles,ChangedFileInventoryError} from '../src/github.mjs';

import {analyzePullRequest} from '../src/pipeline.mjs';
import {analyzePullRequestStep} from '../src/incremental-review.mjs';

const patch='@@ -10,3 +10,2 @@\n keep();\n-guard();\n stay();';
const file={filename:'src/permission.ts',status:'modified',patch};
const finding={path:file.filename,line:11,side:'LEFT',severity:'high',category:'security',
  title:'Guard removed',body:'A caller can now bypass the permission guard.',confidence:0.9};

test('a deletion-only hunk is included in full review coverage',()=>{
  const {batches,coverage}=planReviewBatches([file],{maxBatchCharacters:24000});
  assert.equal(coverage.complete,true);
  assert.equal(coverage.reviewed,1);
  assert.equal(coverage.unanchoredDeletions,0);
  assert.equal(batches.flat()[0].patch,patch);
  assert.deepEqual([...removedLines(patch)],[11]);
});

test('deleted-line findings require the correct old line and LEFT side',()=>{
  assert.deepEqual(validateFindings([finding],[file]),[finding]);
  assert.deepEqual(validateFindings([{...finding,side:'RIGHT'}],[file]),[]);
  assert.deepEqual(validateFindings([{...finding,line:10}],[file]),[]);
  assert.deepEqual(validateFindings([{...finding,side:'CONTEXT'}],[file]),[]);
});

test('GitHub inline review uses LEFT for a deleted guard',async()=>{
  const oldFetch=globalThis.fetch;
  let sent;
  globalThis.fetch=async(_url,request)=>{
    sent=JSON.parse(request.body);
    return {ok:true,text:async()=> '{}'};
  };
  try{
    assert.equal(await postReview({repoFullName:'ibboabdoli-ai/Proffera',prNumber:954,
      headSha:'a'.repeat(40),token:'fixture',summary:'One issue',findings:[finding]}),'inline');
    assert.equal(sent.comments[0].side,'LEFT');
    assert.equal(sent.comments[0].line,11);
    assert.equal(sent.event,'COMMENT');
  }finally{globalThis.fetch=oldFetch;}
});

test('header-looking source text inside a hunk counts as a changed line',()=>{
  assert.deepEqual([...removedLines('@@ -10,3 +10 @@\n---remaining;\n-guard();\n stay();')],[10,11]);
  assert.deepEqual([...addedLines('@@ -10 +10,3 @@\n+++remaining;\n+guard();\n stay();')],[10,11]);
});

test('actual file headers before a hunk are not anchors',()=>{
  const patch='--- a/test\n+++ b/test\n@@ -4 +4 @@\n-old();\n+new();';
  assert.deepEqual([...removedLines(patch)],[4]);
  assert.deepEqual([...addedLines(patch)],[4]);
});

const inventoryHead='a'.repeat(40);
const inventoryFile={filename:'src/a.mjs',status:'modified',additions:1,deletions:1,changes:2,
  patch:'@@ -1 +1 @@\n-old();\n+new();'};
const inventoryCases=[
  ['complete inventory',2,[inventoryFile,{...inventoryFile,filename:'src/b.mjs'}],true],
  ['rename-only metadata',1,[{filename:'src/new.mjs',status:'renamed',additions:0,deletions:0,changes:0}],true],
  ['omitted file',2,[inventoryFile],false],
  ['duplicate filename',2,[inventoryFile,inventoryFile],false],
  ['empty response for nonempty PR',1,[],false],
  ['blank filename',1,[{...inventoryFile,filename:' '}],false],
  ['missing file totals',1,[{filename:inventoryFile.filename,patch:inventoryFile.patch}],false],
  ['inconsistent totals',1,[{...inventoryFile,changes:9}],false],
  ['missing PR count',undefined,[inventoryFile],false],
  ['changed HEAD',1,[inventoryFile],false,'b'.repeat(40)],
  ['changed count',1,[inventoryFile],false,inventoryHead,2],
  ['empty PR',0,[],true],
  ['excess files',1,[inventoryFile,{...inventoryFile,filename:'src/b.mjs'}],false],
  ['duplicate across pages',101,[Array.from({length:100},(_,n)=>({...inventoryFile,filename:'src/'+n+'.mjs'})),[{...inventoryFile,filename:'src/0.mjs'}]],false,inventoryHead,101,true],
  ['valid second page',101,[Array.from({length:100},(_,n)=>({...inventoryFile,filename:'src/'+n+'.mjs'})),[{...inventoryFile,filename:'src/100.mjs'}]],true,inventoryHead,101,true]
];
for(const [name,count,rows,valid,latestHead=inventoryHead,latestCount=count,paginated=false] of inventoryCases){
  test('changed-file inventory: '+name,async()=>{
    const original=globalThis.fetch;
    globalThis.fetch=async url=>{
      const page=String(url).match(/[?&]page=(\d+)/)?.[1];
      const data=page?(paginated?rows[Number(page)-1]??[]:rows):
        {head:{sha:latestHead},changed_files:latestCount};
      return {ok:true,text:async()=>JSON.stringify(data)};
    };
    try{
      const request={repoFullName:'sandbox/sample',prNumber:4,token:'fixture',headSha:inventoryHead,expectedCount:count};
      if(valid)assert.equal((await changedFiles(request)).length,count);
      else await assert.rejects(changedFiles(request),error=>error instanceof ChangedFileInventoryError&&error.nonRetryable===true);
    }finally{globalThis.fetch=original;}
  });
}
for(const [name,run] of [['legacy',analyzePullRequest],['incremental',analyzePullRequestStep]]){
  test(name+' refuses inconsistent exact-head inventory before quota, checkpoint or model',async()=>{
    const original=globalThis.fetch;
    const counts={quota:0,model:0,checkpoint:0,post:0};
    globalThis.fetch=async()=>({ok:true,text:async()=>JSON.stringify([inventoryFile])});
    try{
      const result=await run({reviewId:1,repository:'sandbox/sample',number:4,headSha:inventoryHead,
        installationId:1,postMode:'dry-run'},{
        githubApi:async()=>({head:{sha:inventoryHead},changed_files:2,state:'open',draft:false}),
        installationToken:async()=> 'fixture',
        reserveModelCalls:async()=>{counts.quota++;return true;},
        reviewWithAI:async()=>{counts.model++;throw Error('unexpected model');},
        loadProgress:async()=>{counts.checkpoint++;return null;},
        initProgress:async()=>{counts.checkpoint++;return true;},
        saveProgress:async()=>{counts.checkpoint++;},
        postReview:async()=>{counts.post++;throw Error('unexpected post');}
      });
      assert.equal(result.status,'partial');assert.equal(result.posted,0);
      assert.match(result.summary,/inventory incomplete or inconsistent/);
      assert.deepEqual(counts,{quota:0,model:0,checkpoint:0,post:0});
    }finally{globalThis.fetch=original;}
  });
}
