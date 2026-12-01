import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import Module,{createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url),parent=new Module(fileURLToPath(import.meta.url));
function load(file){const m=new Module(file,parent);m.filename=file;m.paths=require.resolve.paths('typescript');const original=m.require.bind(m);m.require=id=>{if(id.endsWith('.css'))return {};const base=path.resolve(path.dirname(file),id),candidate=[base+'.ts',base+'.tsx'].find(p=>fs.existsSync(p));return id.startsWith('.')&&candidate?load(candidate):original(id);};m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,file);return m.exports;}
const React=require('react'),renderer=require('react-test-renderer');
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {act}=renderer;
process.env.NEXT_PUBLIC_BACKEND_MODE='live';
const ChatApp=load(path.resolve('components/chat-app.tsx')).default;
const fixture=JSON.parse(fs.readFileSync('tests/fixtures/clarification-first.json','utf8'));
const oldFetch=globalThis.fetch,oldError=console.error;
const actions=[];
globalThis.fetch=async url=>{actions.push(url.split('/').at(-1));assert.equal(actions.at(-1),'extract');return {ok:true,json:async()=>structuredClone(fixture)};};
{
 let tree;
 try{
  console.error=()=>{};
  await act(async()=>{tree=renderer.create(React.createElement(ChatApp));});
  assert.equal(tree.root.findAll(n=>n.props.role==='radiogroup'||n.props.role==='radio').length,0);
  await act(async()=>tree.root.findByType('textarea').props.onChange({target:{value:'A trip may cost $3000; I earn $200 a month.'}}));
  await act(async()=>tree.root.findByType('form').props.onSubmit({preventDefault(){}}));
  let output=JSON.stringify(tree.toJSON());
  assert.match(output,/Still unknown/i);assert.match(output,/Monthly income/i);
  assert.equal(tree.root.findAll(n=>typeof n.type==='function'&&n.type.name==='AnswerCard').length,0);
  for(let i=0;i<3;i++){
   const skip=tree.root.findAllByType('button').find(n=>n.props.children==='Not sure, skip this');assert.ok(skip);
   await act(async()=>skip.props.onClick());
  }
  output=JSON.stringify(tree.toJSON());
  assert.match(output,/unknown/i);assert.doesNotMatch(output,/\$1,000/);
  assert.equal(tree.root.findAll(n=>typeof n.type==='function'&&n.type.name==='AnswerCard').length,0);
 }finally{if(tree)await act(async()=>tree.unmount());console.error=oldError;}
}
assert.deepEqual(actions,['extract']);globalThis.fetch=oldFetch;
console.log('PASS: the single chat flow shows required unknowns, ask first, and skip all unknowns without calculation or estimation.');

// A purchase today is complete: zero is a valid horizon, not a missing deadline.
const today=JSON.parse(fs.readFileSync('tests/fixtures/today-purchase.json','utf8'));
const todayActions=[];let todayTree;
globalThis.fetch=async url=>{
 const action=url.split('/').at(-1);todayActions.push(action);
 assert.ok(['extract','calculate'].includes(action));
 return {ok:true,json:async()=>structuredClone(action==='extract'?today.extraction:today.calculation)};
};
try{
 console.error=()=>{};
 await act(async()=>{todayTree=renderer.create(React.createElement(ChatApp));});
 await act(async()=>todayTree.root.findByType('textarea').props.onChange({target:{value:'I have $750 for a $900 laptop. Can I buy it today?'}}));
 await act(async()=>todayTree.root.findByType('form').props.onSubmit({preventDefault(){}}));
 assert.deepEqual(todayActions,['extract','calculate']);
 const cards=todayTree.root.findAll(n=>typeof n.type==='function'&&n.type.name==='AnswerCard');
 assert.equal(cards.length,1);assert.match(JSON.stringify(todayTree.toJSON()),/No/);
 assert.equal(todayTree.root.findAll(n=>n.props?.['data-verification-warning']).length,0);
 assert.equal(todayTree.root.findAllByType('button').filter(n=>n.props.children==='Not sure, skip this').length,0);
}finally{
 globalThis.fetch=oldFetch;console.error=oldError;
 if(todayTree)await act(async()=>todayTree.unmount());
}
console.log('PASS: $750 toward a $900 purchase today reaches Main’s answer card without income, expenses or a repeated zero-month deadline question.');

const surplus = 'monthly_surplus';
const income = 'monthly_income';
const spending = 'monthly_spending';
const budgetFact = (variable, value, evidence) => ({
 variable, value, unit: '$/month', source: value === null ? 'missing' : 'stated',
 source_detail: evidence ? 'From your saved profile' : 'Supplied', ...(evidence ? { evidence } : {}),
});
const budgetExtraction = (facts = []) => {
 const assumptions = [...facts, budgetFact(surplus, null)];
 return {
  model: 'budget_cash_flow', target_variable: surplus, assumptions,
  factors: assumptions.map(f => ({ ...f, role: f.value === null ? 'missing' : 'known' })),
  clarification_questions: [{ target_variable: surplus, question: 'How much is left each month?', why_it_matters: 'Needed for your budget.', required: true }],
  goal_summary: 'Work out your monthly surplus.', confidence_note: '',
 };
};

const oldStorage = globalThis.localStorage;
async function surplusCase({ path, facts = [], profile, answers = [], skip = false, natural = false, expected }) {
 const calls = [];
 let budgetTree;
 globalThis.localStorage = {
  getItem: key => key === 'pennyscope-profile-v1' && profile ? JSON.stringify(profile) : null,
  setItem() {},
 };
 globalThis.fetch = async (url, options) => {
  const action = url.split('/').at(-1);
  calls.push(action);
  if (action === 'extract') return { ok: true, json: async () => budgetExtraction(facts) };
  const request = JSON.parse(options.body);
  if (action === 'correct') {
   assert.ok(natural);
   assert.match(request.user_correction, /after rent and bills I have \$325 left/i);
   const stated = budgetFact(surplus, 325);
   return { ok: true, json: async () => ({
    ...budgetExtraction(), assumptions: [stated], factors: [{ ...stated, role: 'known' }], clarification_questions: [],
   }) };
  }
  assert.equal(action, 'calculate');
  const inputs = request.assumptions.filter(f => f.value !== null);
  const direct = inputs.find(f => f.variable === surplus);
  assert.equal(direct?.value ?? null, path === 'work' ? null : expected);
  if (path === 'work') {
   assert.equal(inputs.find(f => f.variable === income)?.value, 2500);
   assert.equal(inputs.find(f => f.variable === spending)?.value, 1800);
   if (profile) assert.equal(inputs.find(f => f.variable === spending)?.evidence?.source, 'profile');
  }
  const factors = inputs.map(f => ({ ...f, role: 'known' }));
  if (!direct) factors.push({ ...budgetFact(surplus, expected), role: 'derived', source: 'inferred' });
  return { ok: true, json: async () => ({
   status: 'ready', model: 'budget_cash_flow', target_variable: surplus, factors, answer: { headline: 'Here is your budget.' },
  }) };
 };
 try {
  console.error = () => {};
  await act(async () => { budgetTree = renderer.create(React.createElement(ChatApp)); });
  const submit = async value => {
   await act(async () => budgetTree.root.findByType('textarea').props.onChange({ target: { value } }));
   await act(async () => budgetTree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  };
  const click = async label => {
   const button = budgetTree.root.findAllByType('button').find(node => node.props.children === label);
   assert.ok(button, label);
   await act(async () => button.props.onClick());
  };
  await submit('Can you work out my monthly surplus?');
  assert.ok(budgetTree.root.findAllByType('button').some(node => node.props.children === 'I know my monthly surplus'));
  assert.ok(budgetTree.root.findAllByType('button').some(node => node.props.children === 'Help me work it out'));
  if (path) await click(path === 'direct' ? 'I know my monthly surplus' : 'Help me work it out');
  for (const [question, value] of answers) {
   assert.match(JSON.stringify(budgetTree.toJSON()), question);
   await submit(value);
  }
  if (skip) {
   await click('Not sure, skip this');
   assert.deepEqual(calls, ['extract']);
   return;
  }
  assert.deepEqual(calls, natural ? ['extract', 'correct', 'calculate'] : ['extract', 'calculate']);
  const title = path === 'work' ? 'I inferred' : 'You told me';
  const list = budgetTree.root.findAllByType('ul').find(node => node.props['aria-label'] === title);
  assert.ok(list);
  assert.ok(list.findAllByType('li').some(node => node.findAllByType('span').some(span => span.props.children === 'Monthly surplus')));
  const summary = budgetTree.root.findAll(n => typeof n.type === 'function' && n.type.name === 'Understood').at(-1);
  const button = summary.findAllByType('button').find(node => node.findAllByType('span').some(span => span.props.children === 'Monthly surplus'));
  assert.ok(button.findByType('strong').props.children.includes(String(Math.abs(expected))));
 } finally {
  if (budgetTree) await act(async () => budgetTree.unmount());
  globalThis.fetch = oldFetch;
  globalThis.localStorage = oldStorage;
  console.error = oldError;
 }
}

await surplusCase({ path: 'direct', answers: [[/usually have left/, '-$50']], expected: -50 });
await surplusCase({ path: 'direct', natural: true, answers: [[/usually have left/, 'After rent and bills I have $325 left.']], expected: 325 });
await surplusCase({ path: 'work', answers: [[/monthly take-home income/, '2500'], [/including existing recurring expenses/, '1800']], expected: 700 });
await surplusCase({ path: 'work', facts: [budgetFact(income, 2500)], profile: { income: 3000, commitments: 1000, otherExpenses: 800 }, expected: 700 });
await surplusCase({ path: 'work', skip: true });
await surplusCase({ skip: true });
console.log('PASS: monthly surplus clarification supports direct and natural-language answers, guided input, profile reuse, and skip.');
