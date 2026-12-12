// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { renderQuality } from '../../src/webui/quality.ts';
import type { IntegritySummary } from '../../src/content-integrity/model.ts';
const say=(zh:string)=>zh;
it('does not turn N0 into verified completeness and keeps partial coverage visible',()=>{
 const root=document.createElement('div');
 renderQuality(root,{integrity:{state:'N0_NORMAL',completeBookStatus:'UNVERIFIED',wholeWorkScanned:false,units:3,reportId:'report-1'} as IntegritySummary},say);
 expect(root.textContent).toContain('当前审查范围未发现异常');expect(root.textContent).toContain('尚未证实');expect(root.textContent).toContain('部分内容；不能代表全书');expect(root.textContent).toContain('report-1');expect(root.textContent).not.toContain('已证实完整');
});
it('missing reports remain explicitly unverified',()=>{const root=document.createElement('div');renderQuality(root,{},say);expect(root.textContent).toContain('尚无有效质量报告');expect(root.textContent).not.toContain('N0');});
