import { expect, test } from '@playwright/test';
import { login } from './login';

test('record, review and correct a field entry and search for it in the same project', async ({page},info)=>{
  await login(page,'pm@e2e.test');
  const name='Audio reports '+info.project.name;
  const id=await page.evaluate(async name=>{
    const r=await fetch('/api/projects/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})});
    return (await r.json()).id;
  },name);
  await page.route('**/field-reports/voice/status',route=>route.fulfill({json:{transcription:false,formatting:false}}));
  await page.addInitScript(()=>{
    // Provide only a synthetic speech result. No device access or external audio request.
    Object.defineProperty(window,'SpeechRecognition',{value:class{
      onstart!:()=>void;
      onresult!:(e:unknown)=>void;
      onend!:()=>void;
      start(){this.onstart();}
      stop(){
        this.onresult({results:[[{transcript:'We installed two speakers. We need to test the projector. The PIN is 4567.'}]]});
        this.onend();
      }
      abort(){}
    }});
  });
  await page.goto('/jobs/projects/'+id);
  await page.getByTestId('link-project-reports').click();
  await expect(page.getByText(name,{exact:true}).first()).toBeVisible();
  await page.getByTestId('new-field-report').click();
  await page.getByLabel('Visit title').fill('Lounge speakers');
  await page.getByTestId('record-field-report').click();
  await page.getByTestId('stop-field-recording').click();
  await expect(page.getByLabel('Accomplished')).toHaveValue('We installed two speakers.');
  await expect(page.getByLabel('Still to do')).toHaveValue('We need to test the projector.');
  await page.getByTestId('save-field-report').click();
  const detail=page.getByTestId('field-report-detail');
  await expect(detail).toContainText('Lounge speakers');
  await expect(detail).not.toContainText('4567');
  await page.getByRole('button',{name:'Edit report'}).click();
  await page.getByLabel('Additional notes').fill('Patch leads are in the utility closet.');
  await page.getByTestId('save-field-report').click();
  await expect(detail).toContainText('utility closet');
  await page.getByRole('button',{name:/Back to reports|All reports/}).click();
  await page.getByRole('searchbox',{name:'Search reports'}).fill('utility closet');
  await expect(page.getByTestId('field-report-row')).toHaveCount(1);
  await page.getByRole('searchbox',{name:'Search reports'}).fill('unrelated report');
  await expect(page.getByText('No reports match this search.')).toBeVisible();
  await page.goto('/jobs/field-reports');
  await page.getByRole('link',{name:'Equipment',exact:true}).click();
  await expect(page.getByTestId('select-project')).toBeVisible();
});
