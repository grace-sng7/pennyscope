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
