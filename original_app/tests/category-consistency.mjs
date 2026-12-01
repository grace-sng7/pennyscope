import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import Module,{createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url),parent=new Module(fileURLToPath(import.meta.url));
function load(file){const m=new Module(file,parent);m.filename=file;m.paths=require.resolve.paths('typescript');const original=m.require.bind(m);m.require=id=>{if(id.endsWith('.css')){const css=fs.readFileSync(path.resolve(path.dirname(file),id),'utf8');return Object.fromEntries([...css.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(x=>[x[1],x[1]]));}const base=path.resolve(path.dirname(file),id),candidate=[base+'.ts',base+'.tsx'].find(p=>fs.existsSync(p));return id.startsWith('.')&&candidate?load(candidate):original(id);};m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,file);return m.exports;}
const React=require('react'),renderer=require('react-test-renderer');
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {act}=renderer;
const {Understood,WorkingSheet,category}=load(path.resolve('components/chat-parts.tsx'));

// One category rule everywhere: role decides, not source. An approximate amount the user supplied
// (role=known, source=inferred) is "You told me"; only derived values are "I inferred".
const factors=[
 {variable:'goal_amount',value:3000,unit:'$',role:'known',source:'inferred',source_detail:'Approximate amount supplied by the user',evidence:{source:'question',quote:'may cost $3000'}},
 {variable:'monthly_income',value:2000,unit:'$/month',role:'known',source:'stated',source_detail:'Supplied',evidence:{source:'question',quote:'$2000'}},
 {variable:'monthly_surplus',value:350,unit:'$/month',role:'derived',source:'inferred',source_detail:'Worked out'},
 {variable:'current_savings',value:900,unit:'$',role:'known',source:'stated',source_detail:'From profile',evidence:{source:'profile',quote:'900',variable:'current_savings'}},
 {variable:'monthly_expenses',value:null,unit:'$/month',role:'missing',source:'missing',source_detail:'Unknown'},
];
assert.deepEqual(factors.map(category),['stated','stated','inferred','profile','missing']);
const extraction={model:'savings_goal',goal_summary:'Trip',confidence_note:'',clarification_questions:[],factors,assumptions:factors.map(({variable,value,unit,source,source_detail})=>({variable,value,unit,source,source_detail}))};
let tree;const old=console.error;console.error=()=>{};
try{await act(async()=>{tree=renderer.create(React.createElement('div',null,React.createElement(Understood,{extraction,onPick(){}}),React.createElement(WorkingSheet,{extraction,math:null})));});}finally{console.error=old;}
const chipCategory={};
for(const group of tree.root.findAll(n=>n.props?.className==='chipGroup')){
 const caption=group.find(n=>n.props?.className==='chipCaption').props['data-source'];
 for(const chip of group.findAllByType('button'))chipCategory[chip.findAllByType('span')[0].props.children]=caption;
}
const sheetCategory={};
for(const li of tree.root.findAll(n=>n.type==='li'&&n.props['data-source']))sheetCategory[li.find(n=>n.props?.className==='sheetLabel').props.children]=li.props['data-source'];
assert.ok(Object.keys(chipCategory).length>=5,'every factor shown as a chip');
for(const [label,cat] of Object.entries(chipCategory))assert.equal(sheetCategory[label],cat,`${label}: chip "${cat}" vs sheet "${sheetCategory[label]}"`);
assert.equal(chipCategory['Goal amount'],'stated');
assert.equal(chipCategory['Monthly surplus'],'inferred');
console.log('PASS: chips and working sheet use one category per value (role-based; user-supplied approximations are "You told me", derived values "I inferred", profile values apart).');

const laptop = {
 ...extraction,
 target_variable: 'projected_savings',
 clarification_questions: [{ target_variable: 'available_savings', required: true, question: 'How much have you set aside?' }],
 factors: [
  { variable: 'monthly_income', value: 2500, unit: '$/month', role: 'known', source: 'stated', source_detail: 'Supplied' },
  { variable: 'monthly_spending', value: 1800, unit: '$/month', role: 'known', source: 'inferred', source_detail: 'Approximate amount supplied' },
  { variable: 'months', value: 3, unit: 'months', role: 'known', source: 'stated', source_detail: 'Supplied' },
  ...['available_savings', 'projected_savings'].map(variable => ({ variable, value: null, unit: '$', role: 'missing', source: 'missing', source_detail: 'Unknown' })),
 ],
};
const renderLaptop = async (snapshot, math) => {
 const previous = console.error;
 console.error = () => {};
 try {
  await act(async () => tree.update(React.createElement('div', null,
   React.createElement(Understood, { extraction: snapshot, math, onPick() {} }),
   React.createElement(WorkingSheet, { extraction: snapshot, math }))));
 } finally { console.error = previous; }
};
const placeholderMath = { status: 'conditional', factors: [
 { variable: 'available_savings', value: 0, unit: '$', role: 'known', source: 'stated', source_detail: 'Placeholder' },
], explanations: [{ label: 'Projected savings', text: '$0 + $700 × 3 = $2,100' }] };
await renderLaptop(laptop, placeholderMath);
const preview = tree.root.findAllByType('p').map(p => p.children.filter(child => typeof child === 'string').join('')).join(' ');
assert.match(JSON.stringify(tree.toJSON()), /Projected new savings/);
assert.match(preview, /I calculated that you have about \$700 left each month/);
assert.match(preview, /about \$2,100 over/);
assert.doesNotMatch(preview, /\$0/);
const savingsRow = tree.root.findAllByType('li').find(li => li.find(node => node.props.className === 'sheetLabel').props.children === 'Available savings');
assert.equal(savingsRow.props['data-source'], 'missing');
assert.equal(savingsRow.find(node => node.props.className === 'sheetValue').props.children, 'Unknown');

await renderLaptop({ ...laptop, clarification_questions: [] }, placeholderMath);
assert.doesNotMatch(JSON.stringify(tree.toJSON()), /Projected new savings/);
console.log('PASS: savings clarification shows calculated surplus and new savings while preserving unknown starting savings.');


const loan = {
 ...extraction, model: 'debt_repayment', target_variable: 'required_monthly_payment',
 factors: [
  { variable: 'apr', value: 12, unit: '%', source: 'stated', role: 'known', source_detail: 'Supplied' },
  { variable: 'required_monthly_payment', value: null, unit: '$/month', source: 'missing', role: 'missing', source_detail: 'Target' },
 ],
};
const debtMath = { status: 'ready', target_variable: loan.target_variable, explanations: [], factors: [
 { variable: 'monthly_interest_rate', value: 1, unit: '%', source: 'inferred', role: 'derived', source_detail: 'APR divided by twelve' },
] };
await renderLaptop(loan, debtMath);
const inferredGroup = tree.root.findAll(node => node.props.className === 'chipGroup').find(group =>
 group.find(node => node.props.className === 'chipCaption').props.children === 'I inferred');
assert.deepEqual(inferredGroup.findByType('button').findByType('strong').props.children, '1%');
const rateRows = tree.root.findAllByType('li').filter(li =>
 li.find(node => node.props.className === 'sheetLabel').props.children === 'Monthly interest rate');
assert.equal(rateRows.length, 1);
assert.equal(rateRows[0].props['data-source'], 'inferred');
assert.equal(rateRows[0].findByType('strong').props.children, '1%');
console.log('PASS: calculation factors appear once in both chat and worksheet with the same category and value.');
