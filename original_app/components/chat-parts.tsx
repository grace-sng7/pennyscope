'use client';
// Presentational pieces for the chat view. No service calls and no state beyond local UI state.
import { VerificationWarning } from './verification-warning';
import { useState } from 'react';
import { AnswerVisuals, CostBreakdown, type CostItem } from './answer-visuals';
import { PresentationBoundary } from './presentation-boundary';
import { extractionFactors, factorGroups, displayFactors, ROLE_SOURCE, type ModelFactor } from '../lib/model-factors';
import { factLabel, factText } from '../lib/fact-presentation';
import { type CalculationResponse } from '../lib/calculation-contract';
import type { Assumption, ExtractionResponse } from '../lib/extraction';
import { initialApplicationState, money } from '../lib/workspace-model';
import { FieldControl } from './result-view';
import { fromProfile } from '../lib/profile';
import { type Reasoning, type Route } from '../lib/reasoning';
import s from '../app/chat/chat.module.css';

export function show(a: Pick<Assumption, 'value' | 'unit'>): string {
  if (a.value === null || a.value === '') return 'unknown';
  const unit = a.unit ?? '';
  if (typeof a.value === 'number') {
    if (unit.startsWith('$')) return `${money(a.value)}${unit === '$/month' ? '/mo' : unit === '$/occurrence' ? ' each time' : ''}`;
    return `${a.value.toLocaleString('en-US')}${unit && unit !== 'text' ? ` ${unit}` : ''}`;
  }
  return a.value;
}

// One rule for every place a value is shown (chips, working sheet): the factor's role, not its source.
// The backend keeps approximate amounts the user supplied as role=known with source=inferred, so the
// source alone would wrongly show something the user said as "I worked out".
// known -> You told me (stated), derived -> I inferred (inferred), missing -> Still unknown; profile values apart.
export type Category = 'stated' | 'inferred' | 'missing' | 'profile';
export const category = (f: ModelFactor): Category => fromProfile(f) ? 'profile' : ROLE_SOURCE[f.role] ?? f.source;
const CATEGORY_TEXT: Record<Category, string> = { stated: 'you told me', inferred: 'I inferred', missing: 'still unknown', profile: 'from your profile' };

export function EstimateBreakdown({ extraction }: { extraction: ExtractionResponse }) {
  if (extraction.model !== 'savings_goal' || !Array.isArray(extraction.goal_breakdown)) return null;
  const items = extraction.goal_breakdown.slice(0, 12).filter((item): item is CostItem => item
    && typeof item.item === 'string' && typeof item.quote === 'string' && Number.isFinite(item.amount) && item.amount > 0);
  const total = extraction.assumptions.find(fact => fact.variable === 'goal_amount')?.value;
  if (!items.length || (typeof total === 'number' && items.reduce((sum, item) => sum + item.amount, 0) - total > .005)) return null;
  return <CostBreakdown items={items} total={typeof total === 'number' ? total : undefined} />;
}

function displayedChatFactors(extraction: ExtractionResponse, math?: CalculationResponse | null) {
  const factors = new Map(extractionFactors(extraction).map(factor => [factor.variable, factor]));
  for (const factor of math?.factors ?? []) factors.set(factor.variable, factor);
  return displayFactors([...factors.values()], math?.target_variable ?? extraction.target_variable)
    .filter(factor => factor.variable !== 'goal_description');
}

export function Understood({ extraction, math, onPick }: {
  extraction: ExtractionResponse; math?: CalculationResponse | null; onPick: (text: string) => void;
}) {
  const groups = factorGroups(displayedChatFactors(extraction, math));
  if (!groups.length) return null;
  return <section className={s.factorCard} aria-label="Information used">
    {groups.map(group => <div key={group.role} className={s.chipGroup}>
      <span className={s.chipCaption} data-source={group.source}>{group.role === 'derived' ? 'I Inferred' : group.title}</span>
      <div className={s.chips}>{group.factors.map(factor => {
        const source = category(factor);
        return <button key={factor.variable} type="button" data-source={source}
          className={`${s.chip} ${s[source === 'profile' ? 'fromProfile' : source]}`}
          title={`${CATEGORY_TEXT[source]}: ${factor.source_detail}`}
          onClick={() => onPick(`Actually, ${factLabel(factor.variable).toLowerCase()} is `)}>
          <span>{factLabel(factor.variable)}</span>
          {factor.role !== 'missing' && <strong>{factText(factor.value, factor.unit, factor.variable)}</strong>}
        </button>;
      })}</div>
    </div>)}
  </section>;
}

export function Typing() {
  return <span className={s.typing} aria-label="Thinking"><i /><i /><i /></span>;
}

export function QuickReplies({ replies, onPick, disabled }: { replies: string[]; onPick: (text: string) => void; disabled: boolean }) {
  return <div className={s.replies}>{replies.map(r => <button key={r} type="button" disabled={disabled} onClick={() => onPick(r)}>{r}</button>)}</div>;
}

export function QuestionText({ text, verification }: { text: string; verification?: CalculationResponse['verification'] }) {
  return <p className={s.bubbleText}>{text}<VerificationWarning verification={verification} /></p>;
}

// Keep the answer box independent of inputs, worksheet data and presentation details.
export function AnswerCard({ response }: { response: CalculationResponse }) {
  const ok = response.status === 'ready' || response.status === 'conditional';
  if (!ok) return <QuestionText text={response.message ?? ''} verification={response.verification} />;
  const headline = response.answer.summary ?? response.answer.headline;
  const narrative = response.narrative;
  const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const explanation = narrative?.text.trim();
  const repeatsHeadline = explanation && normalized(explanation) === normalized(headline);
  return <div className={`${s.answer} ${s.answerBox}`}>
    <p className={s.headline}>{headline}<VerificationWarning verification={response.verification} /></p>
    {narrative && explanation && !repeatsHeadline && <PresentationBoundary resetKey={response.narrative} fallback={null}><p className={`${s.explain} ${s.answerExplanation}`}>{explanation}</p></PresentationBoundary>}
  </div>;
}

const scenarioState = initialApplicationState();

export function ChatScenario({ response, params, onParam, onReset, disabled, notice }: {
  response: CalculationResponse;
  params: Record<string, string>;
  onParam: (key: string, value: string) => void;
  onReset: () => void;
  disabled: boolean;
  notice: string;
}) {
  const fields = response.parameters.filter(field => field.binding.kind === 'parameter');
  if (!fields.length) return null;
  return <section className={`scenario-controls ${s.scenario}`} aria-label="Explore What If">
    <h3>Explore What If</h3>
    <div className="scenario-control-grid">{fields.map(field =>
      <FieldControl key={field.id} field={field} app={scenarioState} scenario disabled={disabled}
        valueOverride={params[field.id] ?? field.value}
        onChange={(_, value) => onParam(field.id, String(value ?? ''))} />)}</div>
    {Object.keys(params).length > 0 && <button type="button" className={s.link} onClick={onReset} disabled={disabled}>Reset scenario</button>}
    {notice && <p className={s.muted} role="status">{notice}</p>}
  </section>;
}

// Charts, math disclosure and what-if interactions live below
// the answer. Each optional section can fail without taking the answer with it.
export function AnswerSupporting({ response, interactive, disabled, onAsk }: { response: CalculationResponse; interactive: boolean; disabled: boolean; onAsk: (text: string) => void }) {
  if (response.status !== 'ready' && response.status !== 'conditional') return null;
  return <div className={s.supporting} aria-label="Supporting explanation">
    {response.visuals && <PresentationBoundary resetKey={response.visuals} fallback={null}><AnswerVisuals v={response.visuals} target={response.target_variable} /></PresentationBoundary>}
    {response.reasoning?.route.path === 'model' ? <ReasoningPanel r={response.reasoning} /> : <MathPanel response={response} />}
    {interactive && !!response.narrative?.suggestions.length && <div><span className={s.chipCaption}>Try a what-if</span><QuickReplies replies={response.narrative.suggestions} disabled={disabled} onPick={onAsk} /></div>}
  </div>;
}

export function RouteDetails({ route }: { route: Route }) {
  return <div className={s.modelDetails}>
    <strong>{route.title}</strong>
    {route.reason && <p className={s.muted}>{route.reason}</p>}
  </div>;
}

function ReasoningPanel({ r }: { r: Reasoning }) {
  return <details className={s.reasoning}>
    <summary className={s.reasoningToggle}>How I worked it out</summary>
    <RouteDetails route={r.route} />
    {r.steps.length > 0 && <ol className={s.workSteps}>{r.steps.map((step, i) => <li key={i}>
      <div className={s.stepHead}><span>{step.label}</span>{!step.work && <strong>{step.result}</strong>}</div>
      {step.formula && <div className={s.stepFormula}>{step.formula}</div>}
      {step.work && <code className={s.stepWork}>{step.work} {/[≥<>]/.test(step.work) ? '→' : '='} {step.result}</code>}
    </li>)}</ol>}
    {r.notes.map((note, i) => <p key={i} className={s.muted}>{note}</p>)}
  </details>;
}

function MathPanel({ response }: { response: CalculationResponse }) {
  const [open, setOpen] = useState(false);
  if (!response.explanations.length && !response.assumptions.length && !response.limitations.length) return null;
  return <div className={s.math}><button type="button" className={s.link} aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Hide the math' : 'Show the math'}</button>
    {open && <div>{response.explanations.map((step, i) => <p key={i}><strong>{step.label}</strong><br />{step.text}</p>)}
      {response.assumptions.map(item => <p key={item.id} className={s.muted}>Assumption: {item.text}</p>)}
      {response.limitations.map((item, i) => <p key={i} className={s.muted}>{item}</p>)}</div>}
  </div>;
}

// Always-visible record of every value and where it came from: the "framework in the background".
// intro: the home page shows a short explainer here. In a chat the sheet stays blank until values arrive.
export function WorkingSheet({ extraction, math, profileSummary, onProfile, intro = false }: { extraction: ExtractionResponse | null; math: CalculationResponse | null; profileSummary?: string; onProfile?: () => void; intro?: boolean }) {
  const factors = extraction ? displayedChatFactors(extraction, math) : [];
  return <aside className={s.sheet} aria-label="Working sheet">
    <h2>Working sheet</h2>
    {!extraction ? intro && <SheetIntro profileSummary={profileSummary} onProfile={onProfile} /> : <ul>
      {factors.map(a => <li key={a.variable} data-source={category(a)} title={`${CATEGORY_TEXT[category(a)]}: ${a.source_detail}`}>
        <span className={`${s.dot} ${s[category(a) === 'profile' ? 'fromProfile' : category(a)]}`} aria-label={CATEGORY_TEXT[category(a)]} /><span className={s.sheetLabel}>{factLabel(a.variable)}</span><strong className={s.sheetValue}>{factText(a.value, a.unit, a.variable)}</strong></li>)}</ul>}
    {extraction && <p className={s.legend}><span className={`${s.dot} ${s.stated}`} /> stated <span className={`${s.dot} ${s.fromProfile}`} /> profile <span className={`${s.dot} ${s.inferred}`} /> inferred <span className={`${s.dot} ${s.missing}`} /> missing</p>}
    {math && (math.status === 'ready' || math.status === 'conditional') && (math.reasoning?.steps.length
      ? <><h2>The math</h2>{math.reasoning.steps.map((st, i) => <p key={i} className={s.sheetMath}><strong>{i + 1}. {st.label}</strong><br />{st.work ? `${st.work} ${/[≥<>]/.test(st.work) ? '→' : '='} ${st.result}` : st.result}</p>)}</>
      : math.explanations.length > 0 && <><h2>The math</h2>{math.explanations.map((e, i) => <p key={i} className={s.sheetMath}><strong>{e.label}</strong><br />{e.text}</p>)}</>)}
  </aside>;
}

// Home-page version of the sheet: a sample of how values will appear, what the markings mean, and the flow.
function SheetIntro({ profileSummary, onProfile }: { profileSummary?: string; onProfile?: () => void }) {
  return <div className={s.sheetIntro}>
    <p className={s.sheetNote}>fills in as we talk. It looks like this:</p>
    <ul aria-label="Example working sheet">
      <li data-source="stated"><span className={`${s.dot} ${s.stated}`} aria-hidden="true" /><span className={s.sheetLabel}>Monthly income</span><strong className={s.sheetValue}>$2,400/mo</strong></li>
      <li data-source="inferred"><span className={`${s.dot} ${s.inferred}`} aria-hidden="true" /><span className={s.sheetLabel}>Goal amount</span><strong className={s.sheetValue}>$2,500</strong></li>
      <li data-source="missing"><span className={`${s.dot} ${s.missing}`} aria-hidden="true" /><span className={s.sheetLabel}>Current savings</span><strong className={s.sheetValue}>unknown</strong></li>
    </ul>
    <dl className={s.keyList}>
      <div><dt><span className={`${s.dot} ${s.stated}`} aria-hidden="true" />You told me</dt><dd>straight from your words</dd></div>
      <div><dt><span className={`${s.dot} ${s.fromProfile}`} aria-hidden="true" />Profile</dt><dd>saved on this device</dd></div>
      <div><dt><span className={`${s.dot} ${s.inferred}`} aria-hidden="true" />I inferred</dt><dd>my estimate, so check it</dd></div>
      <div><dt><span className={`${s.dot} ${s.missing}`} aria-hidden="true" />Still unknown</dt><dd>I still need it</dd></div>
    </dl>
    <h3 className={s.sheetSub}>How it goes</h3>
    <ol className={s.steps}><li>I show what I understood</li><li>A calculator does the math</li><li>You change anything, see it move</li></ol>
    {onProfile && <div className={s.stickyNote}>
      <p>{profileSummary ? <>Using your profile: {profileSummary}</> : 'Tired of typing your income and rent every time? Save them once.'}</p>
      <button type="button" onClick={onProfile}>{profileSummary ? 'Edit profile' : 'Set up profile'}</button>
    </div>}
  </div>;
}

// The four-step progression guides the conversation but is not shown as steps: just a quiet status line.
const STATUS = ['Getting the picture', 'A couple of questions', 'Running the numbers', 'Here’s where you stand'];
export function Status({ stage, active }: { stage: number; active: boolean }) {
  return active ? <p className={s.status} role="status">{STATUS[stage]}</p> : null;
}
