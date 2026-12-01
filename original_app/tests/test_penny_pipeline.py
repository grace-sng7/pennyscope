"""Decision path: classify -> model inputs -> spreadsheet formulas, or free thinking.

The LLM is mocked. Each exemplar's mocked extraction is the "Given variables"
column of the Formula and Exemplar Review sheet, so these tests check routing,
required-input questions and the Python formula results, not the LLM.
"""
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend_reference'))
import gemini_gateway
import penny_pipeline
from main import app

DATE = dict(reference_date='2026-11-20', timezone='America/New_York')


def fact(variable, value, how='stated'):
    return dict(variable=variable, value=value, how=how, note='test')


class FakeLLM:
    """Answers each stage from a script: model, then extraction(s)."""
    def __init__(self, model, *extractions, free='ANSWER: Here is a free-form answer.', followup='update'):
        self.model, self.extractions, self.free, self.followup = model, list(extractions), free, followup
        self.stages, self.payloads = [], []

    def call_json(self, system, prompt, *, stage, response_schema=None):
        self.stages.append(stage)
        self.payloads.append((stage, json.loads(prompt)))
        if stage == 'model_routing' and 'route a follow-up' in system:
            return {'kind': self.followup, 'model': self.model, 'reason': 'test'}
        if stage == 'model_routing':
            return {'model': self.model, **({'reason': self.reason} if getattr(self, 'reason', None) else {})}
        if stage == 'factor_extraction':
            return self.extractions.pop(0)
        return {'text': 'Explanation from the computed numbers.', 'suggestions': ['What if it costs more?']}

    def call_text(self, system, prompt, *, stage):
        self.stages.append(stage)
        self.payloads.append((stage, json.loads(prompt)))
        return self.free


class Pipeline(unittest.TestCase):
    def run_case(self, question, llm, reply=None):
        with TestClient(app) as client, patch.object(gemini_gateway, 'call_json', llm.call_json), \
                patch.object(gemini_gateway, 'call_text', llm.call_text):
            ex = client.post('/extract', json=dict(user_message=question, **DATE)).json()
            if reply is not None:
                ex = client.post('/correct', json=dict(user_message=question, previous_extraction=ex, user_correction=reply, **DATE)).json()
            if ex.get('chat_fallback') or ex['clarification_questions']:
                return ex, None
            meta = {k: v for k, v in ex.items() if k not in ('assumptions', 'clarification_questions')}
            calc = client.post('/calculate', json=dict(original_question=question, assumptions=ex['assumptions'], extraction_meta=meta))
            self.assertEqual(calc.status_code, 200, calc.text)
            return ex, calc.json()

    def result(self, calc, name):
        value = next(f['value'] for f in calc['factors'] if f['variable'] == name)
        return json.loads(value) if isinstance(value, str) and value[:1] in '[{' else value

    def test_inferred_formula_factors_are_available_in_extraction_and_calculation(self):
        cases = [
            ('budget_cash_flow', 'projected_surplus',
             [fact('monthly_income', 2500), fact('monthly_spending', 1800),
              fact('recurring_cost', 30), fact('recurring_cost_frequency', 'weekly', 'inferred')],
             {'monthly_surplus': 700, 'new_monthly_cost': 130, 'spending_change': 130}),
            ('savings_goal', 'projected_savings',
             [fact('monthly_income', 2500), fact('monthly_spending', 1800),
              fact('months', 3), fact('available_savings', 0)],
             {'monthly_surplus': 700}),
            ('bill_split', 'amounts_owed',
             [fact('total_bill', 75), fact('participants', ['Maya', 'me', 'Alex']), fact('split_method', 'equal', 'inferred')],
             {'number_of_people': 3, 'split_method': 'equal'}),
            ('debt_repayment', 'required_monthly_payment',
             [fact('principal_balance', 1000), fact('apr', 12), fact('payoff_months', 12)],
             {'monthly_interest_rate': 1, 'monthly_interest': 10}),
        ]
        for model, target, facts, expected in cases:
            with self.subTest(model=model):
                ex, calc = self.run_case('Calculate using these details.', FakeLLM(model, dict(target=target, facts=facts)))
                for response in (ex, calc):
                    factors = {f['variable']: f for f in response['factors']}
                    self.assertEqual(len(factors), len(response['factors']))
                    for name, value in expected.items():
                        self.assertEqual(factors[name]['value'], value)
                        self.assertEqual(factors[name]['role'], 'derived')

    def test_partial_calculation_shows_inferred_values_without_filling_unknown_inputs(self):
        llm = FakeLLM('debt_repayment', dict(target='required_monthly_payment', facts=[fact('apr', 12)]))
        ex, calc = self.run_case('What monthly payment do I need at 12% APR?', llm)
        self.assertIsNone(calc)
        factors = {f['variable']: f for f in ex['factors']}
        self.assertEqual(factors['monthly_interest_rate']['value'], 1)
        self.assertEqual(factors['principal_balance']['role'], 'missing')
        self.assertIsNone(factors['principal_balance']['value'])
        self.assertNotIn('monthly_interest', factors)

    def test_saved_profile_provenance_is_preserved(self):
        llm = FakeLLM('budget_cash_flow', dict(target='monthly_surplus', facts=[
            fact('monthly_income', 2500, 'profile'), fact('monthly_spending', 1800)]))
        with TestClient(app) as client, patch.object(gemini_gateway, 'call_json', llm.call_json):
            ex = client.post('/extract', json=dict(user_message='What is left each month?', **DATE,
                                                   financial_profile={'monthly_income': 2500})).json()
            calc = client.post('/calculate', json=dict(original_question='What is left each month?',
                               assumptions=ex['assumptions'], extraction_meta=ex)).json()
        for response in (ex, calc):
            income = next(f for f in response['factors'] if f['variable'] == 'monthly_income')
            self.assertEqual(income['evidence']['source'], 'profile')
            self.assertEqual(income['role'], 'known')

    # ---- Budget & Cash Flow
    def test_B1_monthly_surplus(self):
        llm = FakeLLM('budget_cash_flow', dict(target='monthly_surplus', facts=[fact('monthly_income', 2400), fact('monthly_spending', 1850)]))
        _, calc = self.run_case('I take home $2,400 a month and spend $1,850 total each month. How much do I have left?', llm)
        self.assertEqual(self.result(calc, 'monthly_surplus'), 550)
        self.assertEqual(calc['model'], 'budget_cash_flow')
        self.assertIn('narrative', calc)

    def test_B2_replaced_plan(self):
        llm = FakeLLM('budget_cash_flow', dict(target='projected_surplus', facts=[
            fact('monthly_surplus', 300), fact('replaced_recurring_cost', 45), fact('recurring_cost', 70), fact('recurring_cost_frequency', 'monthly', 'inferred')]))
        _, calc = self.run_case('...switch to a $70 plan...', llm)
        self.assertEqual(self.result(calc, 'spending_change'), 25)
        self.assertEqual(self.result(calc, 'projected_surplus'), 275)

    def test_B3_asks_for_surplus_then_calculates(self):
        script = lambda: FakeLLM('budget_cash_flow',
            dict(target='affordability_status', facts=[fact('replaced_recurring_cost', 1000), fact('recurring_cost', 1400)]),
            dict(target='affordability_status', facts=[fact('monthly_surplus', 500)]))
        q = 'I want to move to a $1,400/month apartment in February. I currently pay $1,000 in rent. Can I swing it?'
        ex, calc = self.run_case(q, script())
        self.assertIsNone(calc)
        self.assertEqual([c['target_variable'] for c in ex['clarification_questions']], ['monthly_surplus'])
        _, calc = self.run_case(q, script(), reply='$500')
        self.assertEqual(self.result(calc, 'projected_surplus'), 100)
        self.assertEqual(self.result(calc, 'affordability_status'), 'Yes')

    def test_B4_partial_expense_does_not_count_as_total_spending(self):
        llm = FakeLLM('budget_cash_flow', dict(target='monthly_surplus', facts=[
            fact('monthly_income', 2000), fact('expense_items', [{'name': 'car insurance', 'amount': 150, 'frequency': 'monthly'}])]))
        ex, calc = self.run_case('I take home $2,000 a month. My car insurance is $150 a month...', llm)
        self.assertIsNone(calc)
        self.assertEqual([c['target_variable'] for c in ex['clarification_questions']], ['monthly_surplus'])

    # ---- Savings
    def test_S1_required_monthly(self):
        llm = FakeLLM('savings_goal', dict(target='required_monthly_savings', facts=[fact('available_savings', 200), fact('goal_amount', 1200), fact('months', 5)]))
        _, calc = self.run_case('...', llm)
        self.assertEqual(self.result(calc, 'required_monthly_savings'), 200)

    def test_S2_projected(self):
        llm = FakeLLM('savings_goal', dict(target='projected_savings', facts=[fact('available_savings', 300), fact('monthly_contribution', 150), fact('months', 4)]))
        _, calc = self.run_case('...', llm)
        self.assertEqual(self.result(calc, 'projected_savings'), 900)

    def test_S3_purchase_today_shortfall(self):
        llm = FakeLLM('savings_goal', dict(target='affordability_status', facts=[fact('available_savings', 750), fact('goal_amount', 900), fact('months', 0)]))
        _, calc = self.run_case('...', llm)
        self.assertEqual(self.result(calc, 'affordability_status'), 'No')
        self.assertEqual(self.result(calc, 'shortfall'), 150)

    def test_affordable_purchase_headline_shows_projected_savings(self):
        llm = FakeLLM('savings_goal', dict(target='affordability_status', facts=[
            fact('monthly_income', 2400), fact('monthly_spending', 1600), fact('available_savings', 900), fact('goal_amount', 2500), fact('months', 4)]))
        _, calc = self.run_case('Can I afford a $2,500 laptop by next March?', llm)
        self.assertEqual(calc['answer']['headline'], 'Yes, you can afford $2,500 in 4 months. You’d have about $4,100 saved, $1,600 more than you need.')
        self.assertEqual(calc['visuals']['kind'], 'one_time')
        self.assertEqual(calc['visuals']['funding'], {'goal': 2500.0, 'from_income': 2500.0, 'from_savings': 0.0, 'short': 0.0})
        self.assertEqual([m['set_aside'] for m in calc['visuals']['timeline']], [800.0, 1600.0, 2400.0, 3200.0])
        reasoning = calc['reasoning']
        self.assertEqual(reasoning['route']['path'], 'model')
        self.assertEqual(reasoning['route']['title'], 'Savings Projection / One Time Affordability')
        self.assertEqual([(st['label'], st['work'], st['result']) for st in reasoning['steps']], [
            ('Monthly contribution', '$2,400 − $1,600', '$800/mo'),
            ('Projected savings', '$900 + $800 × 4', '$4,100'),
            ('Can you afford it?', '$4,100 ≥ $2,500', 'Yes, with $1,600 to spare')])
        self.assertEqual({a['variable'] for a in reasoning['assumptions']},
                         {'monthly_income', 'monthly_spending', 'available_savings', 'goal_amount', 'months'})

    def test_extraction_reports_matched_model_and_reason(self):
        llm = FakeLLM('debt_repayment', dict(target='estimated_payoff_months', facts=[fact('principal_balance', 5000)]))
        llm.reason = 'You’re asking how long a balance takes to pay off.'
        ex, _ = self.run_case('I owe $5,000. How long to pay it off?', llm)
        self.assertEqual(ex['route'], {'path': 'model', 'model': 'debt_repayment', 'title': 'Basic Debt Repayment',
                                       'reason': 'You’re asking how long a balance takes to pay off.'})

    def test_steps_for_each_model(self):
        cases = [
            ('budget_cash_flow', dict(target='affordability_status', facts=[fact('monthly_surplus', 500), fact('replaced_recurring_cost', 1000), fact('recurring_cost', 1400)]),
             ['Change in monthly spending', 'Projected monthly surplus', 'Does it fit?']),
            ('bill_split', dict(target='settlements', facts=[fact('total_bill', 90), fact('participants', ['Alex', 'Jamie', 'me']), fact('split_method', 'equal'), fact('amounts_paid', {'Alex': 90})]),
             ['Each person’s share', 'Net balance', 'Who pays whom']),
            ('debt_repayment', dict(target='estimated_payoff_months', supporting_targets=['total_interest'], facts=[fact('principal_balance', 1000), fact('apr', 12), fact('monthly_payment', 510)]),
             ['Monthly interest rate', 'First month’s interest', 'Months to pay off', 'Total interest', 'Total repayment']),
        ]
        for model, extraction, labels in cases:
            with self.subTest(model):
                _, calc = self.run_case('...', FakeLLM(model, extraction))
                self.assertEqual([st['label'] for st in calc['reasoning']['steps']], labels)

    def test_S4_weekly_deposits(self):
        llm = FakeLLM('savings_goal', dict(target='projected_savings', facts=[
            fact('available_savings', 100), fact('deposit_amount', 60), fact('deposit_frequency', 'weekly'), fact('deposit_count', 8)]))
        _, calc = self.run_case('...', llm)
        self.assertEqual(self.result(calc, 'projected_savings'), 580)

    # ---- Bill splitting
    def test_BL1_equal(self):
        llm = FakeLLM('bill_split', dict(target='amounts_owed', facts=[fact('total_bill', 96), fact('participants', 3), fact('split_method', 'equal')]))
        _, calc = self.run_case('...', llm)
        self.assertEqual(set(self.result(calc, 'amounts_owed').values()), {'32.00'})

    def test_BL2_itemized(self):
        llm = FakeLLM('bill_split', dict(target='amounts_owed', facts=[
            fact('participants', ['Maya', 'me']), fact('split_method', 'itemized', 'inferred'), fact('tax_amount', 0), fact('tip_amount', 0),
            fact('items', [{'name': 'pizza', 'amount': 24, 'shared_by': ['Maya', 'me']}, {'name': 'drink', 'amount': 6, 'shared_by': ['me']}])]))
        _, calc = self.run_case('...', llm)
        self.assertEqual(self.result(calc, 'amounts_owed'), {'Maya': '12.00', 'me': '18.00'})
        self.assertEqual(calc['answer']['headline'], 'Maya pays $12 and you pay $18.')

    def test_BL3_settlement_infers_zero_payments(self):
        llm = FakeLLM('bill_split', dict(target='settlements', facts=[
            fact('total_bill', 90), fact('participants', ['Alex', 'Jamie', 'me']), fact('split_method', 'equal'), fact('amounts_paid', {'Alex': 90})]))
        _, calc = self.run_case('...', llm)
        transfers = self.result(calc, 'settlements')
        self.assertEqual(sorted((t['from'], t['to'], t['amount']) for t in transfers), [('Jamie', 'Alex', '30.00'), ('me', 'Alex', '30.00')])

    def test_BL4_asks_split_method(self):
        llm = FakeLLM('bill_split', dict(target='amounts_owed', facts=[fact('total_bill', 84), fact('participants', 3)]))
        ex, calc = self.run_case('...', llm)
        self.assertIsNone(calc)
        self.assertEqual(ex['clarification_questions'][0]['question'], 'Do you want to split it evenly or by what each person ordered?')

    # ---- Debt
    def test_D1_zero_apr_payoff(self):
        llm = FakeLLM('debt_repayment', dict(target='estimated_payoff_months', facts=[fact('principal_balance', 1200), fact('apr', 0), fact('monthly_payment', 200)]))
        _, calc = self.run_case('...', llm)
        self.assertEqual(self.result(calc, 'estimated_payoff_months'), 6)

    def test_D2_payoff_and_total_interest(self):
        llm = FakeLLM('debt_repayment', dict(target='estimated_payoff_months', supporting_targets=['total_interest'],
                                             facts=[fact('principal_balance', 1000), fact('apr', 12), fact('monthly_payment', 510)]))
        _, calc = self.run_case('...', llm)
        self.assertEqual(self.result(calc, 'estimated_payoff_months'), 2)
        self.assertEqual(self.result(calc, 'total_interest'), 15)
        self.assertEqual(calc['answer']['headline'], 'You’d pay it off in 2 months, paying $15 in interest.')

    def test_D3_required_payment(self):
        llm = FakeLLM('debt_repayment', dict(target='required_monthly_payment', facts=[fact('principal_balance', 900), fact('apr', 0), fact('payoff_months', 6)]))
        _, calc = self.run_case('...', llm)
        self.assertEqual(self.result(calc, 'required_monthly_payment'), 150)

    def test_D4_asks_apr(self):
        llm = FakeLLM('debt_repayment', dict(target='estimated_payoff_months', facts=[fact('principal_balance', 5000), fact('monthly_payment', 200)]))
        ex, calc = self.run_case('...', llm)
        self.assertIsNone(calc)
        self.assertEqual(ex['clarification_questions'][0]['question'], 'What’s the APR on that balance?')

    # ---- Fallback
    def test_no_model_uses_free_thinking(self):
        llm = FakeLLM('none', free='ANSWER: Index funds spread risk across many companies.')
        ex, calc = self.run_case('Should I put my bonus in an index fund?', llm)
        self.assertIsNone(calc)
        self.assertEqual(ex['chat_fallback'], {'kind': 'answer', 'text': 'Index funds spread risk across many companies.'})
        self.assertNotIn('factor_extraction', llm.stages)
        self.assertEqual(ex['route']['path'], 'free')

    def test_new_question_mid_chat_switches_model(self):
        llm = FakeLLM('debt_repayment', dict(target='estimated_payoff_months', facts=[fact('principal_balance', 5000), fact('monthly_payment', 200)]))
        with TestClient(app) as client, patch.object(gemini_gateway, 'call_json', llm.call_json):
            ex = client.post('/extract', json=dict(user_message='I owe $5,000...', **DATE)).json()
            llm.model, llm.followup = 'bill_split', 'new'
            llm.extractions.append(dict(target='amounts_owed', facts=[fact('total_bill', 60), fact('participants', 2), fact('split_method', 'equal')]))
            ex = client.post('/correct', json=dict(user_message='I owe $5,000...', previous_extraction=ex, user_correction='Different question: split $60 evenly between 2 of us.', **DATE)).json()
        self.assertEqual(ex['model'], 'bill_split')
        self.assertNotIn('principal_balance', [a['variable'] for a in ex['assumptions']])

    def test_followup_outside_the_models_is_answered_freely_with_the_last_result(self):
        llm = FakeLLM('savings_goal', dict(target='affordability_status', facts=[
            fact('monthly_income', 2400), fact('monthly_spending', 1600), fact('available_savings', 900), fact('goal_amount', 2500), fact('months', 4)]),
            free='ANSWER: Yes, waiting a month would leave more room.', followup='free')
        with TestClient(app) as client, patch.object(gemini_gateway, 'call_json', llm.call_json), patch.object(gemini_gateway, 'call_text', llm.call_text):
            ex = client.post('/extract', json=dict(user_message='Can I afford a $2,500 laptop by March?', **DATE)).json()
            ex = client.post('/correct', json=dict(user_message='Can I afford a $2,500 laptop by March?', previous_extraction=ex,
                                                   user_correction='Is it smarter to wait for a sale?', **DATE)).json()
        self.assertEqual(ex['chat_fallback']['kind'], 'answer')
        self.assertEqual(ex['model'], 'savings_goal')  # the calculation stays available for later follow-ups
        self.assertEqual(ex['route']['path'], 'free')
        free_payload = next(p for stage, p in llm.payloads if stage == 'chat_fallback')
        self.assertEqual(free_payload['previous_calculation']['results']['projected_savings'], 4100.0)
        self.assertNotIn('factor_extraction', llm.stages[2:])

    def test_how_much_can_i_spend_uses_projected_savings(self):
        llm = FakeLLM('savings_goal', dict(target='projected_savings', facts=[
            fact('monthly_income', 2400), fact('monthly_spending', 1600), fact('available_savings', 900), fact('months', 4), fact('goal_description', 'laptop')]))
        _, calc = self.run_case('How much can I spend on a laptop by March?', llm)
        self.assertEqual(calc['answer']['headline'], 'You’d have about $4,100 saved in 4 months. That’s the most you could put toward the laptop without borrowing.')

    def test_headlines_are_plain_sentences(self):
        cases = [
            ('budget_cash_flow', dict(target='monthly_surplus', facts=[fact('monthly_income', 2400), fact('monthly_spending', 1850)]), 'You have about $550 left each month.'),
            ('budget_cash_flow', dict(target='affordability_status', facts=[fact('monthly_surplus', 500), fact('replaced_recurring_cost', 1000), fact('recurring_cost', 1400)]),
             'Yes, it fits your budget. You’d still have about $100 left each month.'),
            ('savings_goal', dict(target='affordability_status', facts=[fact('available_savings', 750), fact('goal_amount', 900), fact('months', 0)]),
             'Not quite. You’d have about $750 today, $150 short of $900.'),
            ('savings_goal', dict(target='required_monthly_savings', facts=[fact('available_savings', 200), fact('goal_amount', 1200), fact('months', 5)]),
             'You’d need to save $200 a month to reach $1,200 in 5 months.'),
            ('bill_split', dict(target='amounts_owed', facts=[fact('total_bill', 96), fact('participants', 3), fact('split_method', 'equal')]), 'Each person pays $32.'),
            ('bill_split', dict(target='settlements', facts=[fact('total_bill', 90), fact('participants', ['Alex', 'Jamie', 'me']), fact('split_method', 'equal'), fact('amounts_paid', {'Alex': 90})]),
             'Jamie pays Alex $30 and you pay Alex $30.'),
            ('debt_repayment', dict(target='required_monthly_payment', facts=[fact('principal_balance', 900), fact('apr', 0), fact('payoff_months', 6)]),
             'You’d need to pay $150 a month to clear it in 6 months.'),
        ]
        for model, extraction, expected in cases:
            with self.subTest(expected):
                _, calc = self.run_case('...', FakeLLM(model, extraction))
                self.assertEqual(calc['answer']['headline'], expected)
                self.assertNotIn('status', calc['answer']['headline'].lower())

    def test_budget_change_has_before_and_after_charts(self):
        llm = FakeLLM('budget_cash_flow', dict(target='affordability_status', facts=[
            fact('monthly_income', 3000), fact('monthly_spending', 2500), fact('replaced_recurring_cost', 1000), fact('recurring_cost', 1400)]))
        _, calc = self.run_case('Can I move to a $1,400 apartment?', llm)
        self.assertEqual(calc['visuals']['kind'], 'recurring')
        self.assertEqual(calc['visuals']['budget_after']['goal'], 400.0)

    def test_unknown_inputs_and_bad_values_are_dropped(self):
        facts = penny_pipeline._clean('debt_repayment', [fact('principal_balance', '$1,000'), fact('apr', '12%'), fact('goal_amount', 5), fact('monthly_payment', -3)])
        self.assertEqual({k: v['value'] for k, v in facts.items()}, {'principal_balance': 1000, 'apr': 12})


if __name__ == '__main__':
    unittest.main()
