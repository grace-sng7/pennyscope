"""Exercise presentation through the active FastAPI calculation route."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend_reference'))
import penny_pipeline as pipeline
from main import app


def calculate(model, target, inputs, **request):
    data = dict(original_question='Can I make this work?', assumptions=[
        dict(variable=key, value=value, source='stated', source_detail='User supplied')
        for key, value in inputs.items()
    ], extraction_meta=dict(model=model, target_variable=target), **request)
    result = TestClient(app).post('/calculate', json=data)
    assert result.status_code == 200, result.text
    return result.json()


SAVINGS = dict(available_savings=100, monthly_contribution=50, months=4, goal_amount=300)


class LivePresentation(unittest.TestCase):
    @patch.object(pipeline, '_call_json', side_effect=RuntimeError('Offline'))
    def test_savings_visual_matches_formula(self, _):
        response = calculate('savings_goal', 'affordability_status', SAVINGS)
        self.assertEqual(response['status'], 'ready')
        self.assertEqual(response['visuals']['funding'],
                         dict(goal=300, from_income=200, from_savings=100, short=0))
        self.assertEqual(response['visuals']['timeline'][-1]['set_aside'], 200)

    @patch.object(pipeline, '_call_json', side_effect=RuntimeError('Offline'))
    def test_replacement_cost_is_net_change(self, _):
        response = calculate('budget_cash_flow', 'projected_surplus',
                             dict(monthly_surplus=700, recurring_cost=1400, replaced_recurring_cost=1000))
        after = response['visuals']['budget_after']
        self.assertEqual((after['basis'], after['goal'], after['left_over']), ('surplus', 400, 300))

    def test_grounded_generated_narrative_and_followups_win(self):
        text = 'Your $100 balance and $200 in contributions cover the $300 goal.'
        questions = ['What if I have $400 as my goal?']
        with patch.object(pipeline, '_call_json', return_value=dict(text=text, suggestions=questions)) as llm:
            response = calculate('savings_goal', 'affordability_status', SAVINGS)
        self.assertEqual(response['narrative'], dict(text=text, suggestions=questions))
        self.assertEqual(llm.call_args.args[1]['results']['projected_savings'], 300)
        self.assertEqual(llm.call_args.args[1]['visuals']['funding']['goal'], 300)

    def test_invented_result_uses_fallback(self):
        with patch.object(pipeline, '_call_json', return_value=dict(text='You will have $99,999.', suggestions=[])):
            response = calculate('savings_goal', 'affordability_status', SAVINGS)
        self.assertIn('cover the goal', response['narrative']['text'])
        self.assertTrue(response['narrative']['suggestions'])

    def test_scenario_updates_result_chart_and_explanation_together(self):
        with patch.object(pipeline, '_call_json', return_value=dict(
                text='You would have $380 toward the goal.', suggestions=['What if I save less?'])) as llm:
            response = calculate('savings_goal', 'affordability_status', SAVINGS,
                                 parameters={'monthly_contribution': 70, 'unsupported_key': 999})
        self.assertEqual(llm.call_args.args[1]['results']['projected_savings'], 380)
        self.assertEqual(response['visuals']['timeline'][-1]['set_aside'], 280)
        self.assertIn('$380', response['narrative']['text'])
        self.assertTrue(any(p['key'] == 'monthly_contribution' and p['value'] == 70 for p in response['parameters']))
        self.assertNotIn('unsupported_key', response['answer']['headline'])

    def test_fractional_horizon_does_not_recalculate(self):
        with patch.object(pipeline, '_call_json') as llm:
            response = calculate('savings_goal', 'affordability_status', SAVINGS, parameters={'months': 2.5})
        self.assertEqual(response['status'], 'needs_input')
        llm.assert_not_called()

    def test_extraction_keeps_only_quoted_price_evidence(self):
        question = 'Can I afford a $300 trip? The train is about $100 and the hotel is $200.'
        draft = dict(target='affordability_status', facts=[dict(variable='goal_amount', value=300, how='stated')],
                     goal_breakdown=[
                         dict(item='Train', amount=100, quote='train is about $100'),
                         dict(item='Hotel', amount=200, quote='hotel is $200'),
                         dict(item='Food', amount=42, quote='food is $42'),
                         dict(item='Taxi', amount=42, quote='hotel is $200'),
                     ])
        with patch.object(pipeline, '_call_json', side_effect=[
                dict(model='savings_goal', reason='One-time trip'), draft]):
            response = TestClient(app).post('/extract', json=dict(
                user_message=question, reference_date='2026-11-28', timezone='America/New_York'))
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual([item['item'] for item in response.json()['goal_breakdown']], ['Train', 'Hotel'])

    def test_bill_and_debt_keep_the_formula_and_allow_contextual_narration(self):
        cases = [
            ('bill_split', 'amounts_owed', dict(total_bill=120, participants='["A","B","C"]', split_method='equal'),
             'Each person owes $40.', 'What if A already paid the $120?', '40'),
            ('debt_repayment', 'estimated_payoff_months', dict(principal_balance=1000, apr=0, monthly_payment=100),
             'At 0% APR, your $100 payments clear the loan in 10 months.', 'What if I pay $125 per month?', '10'),
        ]
        for model, target, inputs, text, question, expected in cases:
            with self.subTest(model=model), patch.object(
                    pipeline, '_call_json', return_value=dict(text=text, suggestions=[question])):
                response = calculate(model, target, inputs)
                self.assertEqual(response['model'], model)
                self.assertIn(expected, response['answer']['headline'])
                self.assertEqual(response['narrative'], dict(text=text, suggestions=[question]))
                self.assertEqual(response['parameters'], [])


class BudgetGoalTargets(unittest.TestCase):
    @patch.object(pipeline, '_call_json', side_effect=RuntimeError('Offline'))
    def test_budget_goals_rearrange_current_surplus(self, _):
        cases = [
            ('required_spending_reduction', 900, 200, 900),
            ('required_income_increase', 900, 200, 900),
            ('maximum_additional_spending', 400, 300, 400),
            ('maximum_additional_spending', None, 700, 0),
            ('required_spending_reduction', 600, 0, 700),
        ]
        for target, goal, amount, remaining in cases:
            with self.subTest(target=target, goal=goal):
                inputs = dict(monthly_income=2500, monthly_spending=1800)
                if goal is not None:
                    inputs['desired_monthly_surplus'] = goal
                response = calculate('budget_cash_flow', target, inputs)
                self.assertEqual(response['status'], 'ready')
                self.assertEqual(next(f['value'] for f in response['factors'] if f['variable'] == target), amount)
                self.assertEqual(response['visuals']['budget_now']['left_over'], 700)
                self.assertEqual(response['visuals']['budget_after']['left_over'], remaining)
                self.assertTrue(response['reasoning']['steps'])
                self.assertTrue(response['narrative']['suggestions'])

    @patch.object(pipeline, '_call_json', side_effect=RuntimeError('Offline'))
    def test_budget_goal_missing_inputs_and_feasibility(self, _):
        cut = 'required_spending_reduction'
        missing = calculate('budget_cash_flow', cut, dict(monthly_surplus=700))
        self.assertEqual([i['variable'] for i in missing['missing_inputs']], ['desired_monthly_surplus'])
        missing = calculate('budget_cash_flow', cut, dict(monthly_income=2500, desired_monthly_surplus=900))
        self.assertEqual([i['variable'] for i in missing['missing_inputs']], ['monthly_spending'])
        impossible = calculate('budget_cash_flow', cut, dict(
            monthly_income=2500, monthly_spending=1800, desired_monthly_surplus=2600))
        self.assertIn('Cuts alone cannot reach', impossible['answer']['headline'])
        self.assertNotIn('budget_after', impossible['visuals'])
        limit = calculate('budget_cash_flow', 'maximum_additional_spending', dict(
            monthly_surplus=-200, desired_monthly_surplus=100))
        self.assertIn('$0.00', limit['answer']['headline'])
        self.assertIn('$300 below', limit['narrative']['text'])

    def test_extraction_and_scenario_update_share_the_budget_goal(self):
        question = 'My monthly income is $2,500 and my expenses are $1,800. How much do I need to cut my spending to save $900 per month?'
        target = 'required_spending_reduction'
        values = dict(monthly_income=2500, monthly_spending=1800, desired_monthly_surplus=900)
        draft = dict(target=target, facts=[dict(variable=k, value=v, how='stated') for k, v in values.items()])
        with patch.object(pipeline, '_call_json', side_effect=[
                dict(model='budget_cash_flow'), draft,
                dict(text='Cut $300 per month to save $1,000.', suggestions=['What if I increase my income instead?']),
        ]) as provider:
            with TestClient(app) as client:
                extraction = client.post('/extract', json=dict(
                    user_message=question, reference_date='2026-11-28', timezone='America/New_York')).json()
                self.assertEqual(extraction['target_variable'], target)
                self.assertEqual(extraction['clarification_questions'], [])
                result = client.post('/calculate', json=dict(
                    original_question=question, assumptions=extraction['assumptions'],
                    parameters={'desired_monthly_surplus': 1000}, extraction_meta=extraction)).json()
        prompt, _, _, schema = provider.call_args_list[1].args
        self.assertIn('desired_monthly_surplus', prompt)
        self.assertIn(target, schema['properties']['target']['enum'])
        self.assertIn('$300.00', result['answer']['headline'])
        self.assertEqual(result['visuals']['budget_after']['left_over'], 1000)
        self.assertEqual(result['narrative']['text'], 'Cut $300 per month to save $1,000.')


class DirectAnswerPresentation(unittest.TestCase):
    @patch.object(pipeline, '_call_json', side_effect=RuntimeError('Offline'))
    def test_headlines_answer_questions_across_the_four_models(self, _):
        cases = [
            ('budget_cash_flow', 'required_spending_reduction', dict(
                monthly_income=2500, monthly_spending=1800, desired_monthly_surplus=900), 'Cut spending by $200 per month.'),
            ('savings_goal', 'affordability_status', {**SAVINGS, 'goal_amount': 350}, 'You would still be $50 short.'),
            ('bill_split', 'amounts_owed', dict(
                total_bill=120, participants='["A","B","C"]', split_method='equal'), 'Each person owes $40.'),
            ('debt_repayment', 'estimated_payoff_months', dict(
                principal_balance=1000, apr=0, monthly_payment=100), 'You’ll pay off the debt in 10 months.'),
        ]
        for model, target, inputs, summary in cases:
            with self.subTest(target=target):
                result = calculate(model, target, inputs)
                self.assertEqual(result['answer']['summary'], summary)
                self.assertTrue(result['narrative']['suggestions'])
