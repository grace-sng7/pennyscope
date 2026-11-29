"""Optional Grace-style presentation of the selected answer, never a solver/router.

The active pipeline builds charts from formula inputs and results. The legacy
attachment retains its independent verification policy. Presentation cannot
change the answer.
Adapted from Grace 086b79b's funding/budget/timeline/options presentation.
"""
import copy
import math
import re
from decimal import Decimal, ROUND_HALF_UP


def num(value):
    if isinstance(value,bool):raise ValueError('Not an amount')
    n=Decimal(str(value))
    if not n.is_finite():raise ValueError('Not finite')
    return n


def rounded(value):return float(num(value).quantize(Decimal('.01'),rounding=ROUND_HALF_UP))
def money(value):
    n=rounded(value)
    sign='-' if n<0 else '';n=abs(n)
    return sign+(f'${n:,.0f}' if n==int(n) else f'${n:,.2f}')


def budget(income,spending,contribution,entries=None,basis='income'):
    expenses=[]
    if entries:
        # Raw nonmonthly categories stay out of a monthly plot; use the verified
        # complete monthly total instead of quietly treating raw values as monthly.
        if all(e.get('frequency','monthly')=='monthly' for e in entries):
            expenses=[{'label':e.get('name','Expenses'),'amount':rounded(e['amount'])} for e in entries]
    if not expenses and spending:expenses=[{'label':'Expenses','amount':rounded(spending)}]
    if abs(sum(num(e['amount']) for e in expenses)-spending)>Decimal('.02'):return None
    return dict(income=rounded(income),expenses=expenses,goal=rounded(contribution),left_over=rounded(income-spending-contribution),basis=basis)


def savings(inputs,actual,target,value,facts,reference,project=None):
    start=num(inputs['current_savings']);n=inputs.get('months',actual.get('months'))
    if target in ('months_to_goal','goal_deadline'):n=value
    if n is None or num(n)!=int(num(n)) or int(num(n))<0:return None
    n=int(num(n));goal=num(inputs['target']) if inputs.get('target') is not None else None
    c=num(value) if target in ('required_monthly_savings','monthly_contribution') else num(actual.get('monthly_savings',0 if n==0 else None))
    if start<0 or c<0:return None
    result={'kind':'one_time','options':[],'base_date':reference}
    if goal is not None:
        earned=c*n;draw=min(start,max(Decimal(0),goal-earned));short=max(Decimal(0),goal-earned-start)
        result['funding']=dict(goal=rounded(goal),from_income=rounded(min(earned,goal)),from_savings=rounded(draw),short=rounded(short))
        capacity=num(actual['monthly_surplus']) if actual.get('monthly_surplus') is not None else None
        def option(label,monthly,from_savings,months=n,current=False,plan_goal=goal):
            shortfall = (num(project('affordability', from_savings, monthly_savings=monthly,
                                     months=months, target=plan_goal)['shortfall'])
                         if project else max(Decimal(0), plan_goal-monthly*months-from_savings))
            if capacity is not None:shortfall=max(shortfall,(monthly-capacity)*months)
            return dict(label=label,current=current,feasible=shortfall<=Decimal('.01'),goal=rounded(plan_goal),months=months,budget_checked=capacity is not None,
                        monthly=rounded(monthly),from_savings=rounded(from_savings),savings_left=rounded(start-from_savings),short=rounded(shortfall))
        result['options'].append(option('Current plan',c,draw,current=True))
        if n:
            minimum=(max(Decimal(0),goal-start)/n).quantize(Decimal('.01'),rounding='ROUND_CEILING')
            if minimum<c:result['options'].append(option('Lower monthly saving, using available savings',minimum,min(start,max(Decimal(0),goal-minimum*n))))
            untouched=(goal/n).quantize(Decimal('.01'),rounding='ROUND_CEILING')
            if untouched!=c:
                opt=option('Keep existing savings untouched',untouched,Decimal(0))
                result['options'].append(opt)
            if short>0:
                if c>0:
                    later=math.ceil((goal-start)/c)
                    if later>n:result['options'].append(option(f'Delay the goal by {later-n} months',c,min(start,max(Decimal(0),goal-c*later)),months=later))
                lower=start+c*n
                if lower>0:result['options'].append(option(f'Lower the goal to {money(lower)}',c,start,plan_goal=lower))
        if start>=goal and n:result['options'].append(option('Pay from available savings now',Decimal(0),goal,months=0))
        if 0<n<=60:result['timeline']=[dict(month=i,set_aside=rounded(c*i)) for i in range(1,n+1)]
    elif 0<n<=60:
        result['timeline']=[dict(month=i,set_aside=rounded(start+c*i)) for i in range(1,n+1)]
    if inputs.get('monthly_income') is not None and actual.get('monthly_spending') is not None:
        result['budget']=budget(num(inputs['monthly_income']),num(actual['monthly_spending']),c,inputs.get('spending_entries'))
    return result


def recurring(inputs,actual,target,value):
    before=num(actual['monthly_surplus'])
    after=num(value) if target=='projected_surplus' else num(actual['scenario_monthly_surplus'])
    change=before-after
    if change<0:return None # income improvements need another chart, not a negative expense segment
    if inputs.get('monthly_surplus') is not None:
        now=budget(before,Decimal(0),Decimal(0),basis='surplus')
        then=budget(before,Decimal(0),change,basis='surplus')
    elif actual.get('monthly_income') is not None and actual.get('monthly_spending') is not None:
        income=num(actual['monthly_income']);spending=num(actual['monthly_spending'])
        now=budget(income,spending,Decimal(0),inputs.get('spending_entries'))
        then=budget(income,spending,change,inputs.get('spending_entries'))
    else:return None
    if now is None or then is None:return None
    return dict(kind='recurring',budget_now=now,budget_after=then,options=[
        dict(label='Without the new cost',current=False,feasible=before>=0,goal=0,left_each_month=rounded(before)),
        dict(label='With the new cost',current=True,feasible=after>=0,goal=rounded(change),left_each_month=rounded(after),short=rounded(max(Decimal(0),-after)))])


def narrative(response,visuals,inputs,actual):
    """Grace's explanation + suggested user messages, grounded in the chosen plan."""
    model=response.get('model');target=response.get('target_variable');matched=response.get('verification',{}).get('status')=='matched'
    if matched and visuals and visuals['kind']=='one_time':
        c=num(actual.get('required_monthly_savings',actual.get('monthly_savings',0)));n=inputs.get('months',actual.get('months'))
        start=num(inputs['current_savings']);goal=inputs.get('target')
        if int(n)==0:
            text=f"For a purchase today, you have {money(start)} toward the {money(goal)} price." if goal is not None else f"You have {money(start)} available today."
            if visuals.get('funding') and num(visuals['funding']['short'])>0:text+=f" You need {money(visuals['funding']['short'])} more."
        elif goal is None:
            text=f"Adding {money(c)} a month for {n} months brings your balance to {money(start+c*int(n))}."
        else:
            text=f"Saving {money(c)} a month for {n} months adds {money(c*int(n))}."
            f=visuals.get('funding',{});draw=num(f.get('from_savings',0));short=num(f.get('short',0))
            if short>0:text+=f" Even using your available savings, you would be {money(short)} short."
            elif draw>0:text+=f" You would use {money(draw)} from savings to cover the rest."
            else:text=f'At {money(c)} a month, you can save {money(c*int(n))} in {n} months without using your existing savings.'
        suggestions=([f'What if the price is {money(start)} instead?', 'What if I buy it later?'] if int(n)==0 else [f'What if I have {int(n)+1} months instead?',f'What if I save {money(max(Decimal(1),c*Decimal(".8")))} each month?'])
    elif matched and visuals and visuals['kind']=='recurring':
        b=visuals['budget_now'];a=visuals['budget_after'];change=num(a['goal'])
        text=f"The additional {money(change)} monthly cost takes your monthly cushion from {money(b['left_over'])} to {money(a['left_over'])}."
        if a['left_over']<0:text+=' That would create a monthly shortfall.'
        full=num(inputs.get('spending_change',change))
        suggestions=[f'What if the new recurring cost is {money(full*Decimal(".9"))} per month?',f'What if I have {money(num(b["left_over"])+100)} left each month before the new cost?']
    else:
        detail=response.get('answer',{}).get('headline','')
        text=detail
        if response.get('verification',{}).get('status')=='mismatch':text+=' The independent check differs, so review the warning before relying on this result.'
        elif not matched:text+=' The independent check could not verify this result.'
        suggestions={'savings_goal':['What if I have one more month?','What if I save less each month?'],
                     'bill_split':['What if we split it equally instead?','What if the tip changes?'],
                     'debt_repayment':['What if I increase my monthly payment?','What if I pay it off sooner?']}.get(model,[])
    return {'text':text,'suggestions':suggestions}


def attach(response,draft,selection,req,facts,actual):
    """Best-effort only; never mutate the core response or require chart inputs."""
    if response.get('status') not in ('ready','conditional'):return response
    result=copy.deepcopy(response);visuals=None
    actual=copy.deepcopy(actual) if actual else actual
    if actual and actual.get('monthly_spending') is None and actual.get('monthly_savings') is not None:
        native=(selection or {}).get('input_plan',{}).get('inputs',{})
        if native.get('monthly_income') is not None and native.get('spending_entries'):
            actual['monthly_spending']=str(num(native['monthly_income'])-num(actual['monthly_savings']))
    inputs=(selection or {}).get('input_plan',{}).get('inputs') or draft.get('inputs',{})
    try:
        if response.get('verification',{}).get('status')=='matched' and actual:
            if response.get('model')=='savings_goal':
                visuals=savings(inputs,actual,response['target_variable'],response['verification']['main_value'],facts,
                                req.get('extraction_meta',{}).get('selection_state',{}).get('reference_date'))
            elif response.get('model')=='budget_cash_flow':visuals=recurring(inputs,actual,response['target_variable'],response['verification']['main_value'])
    except (ValueError,TypeError,KeyError,ArithmeticError):visuals=None
    if visuals:result['visuals']=visuals
    result['narrative']=narrative(response,visuals,inputs,actual or {})
    calendar_note=next((a.get('source_detail') for a in facts.values() if a.get('source_detail','').startswith('Calendar assumption:')),None)
    if calendar_note:
        import calendar_horizon
        result['narrative']['text']+=' '+calendar_horizon.short_note(calendar_note)
        result.setdefault('assumptions',[]).append({'id':'calendar-timing','text':calendar_note})
    proposed=draft.get('narrative')
    # A chart's narrative is assembled from its exact current-plan fields. A
    # free-form draft can otherwise relabel a known amount (e.g. call the $300
    # remainder the rent increase), despite passing a numeric allowlist.
    if not visuals and response.get('verification',{}).get('status')=='matched' and isinstance(proposed,dict):
        try:
            from answer_verification import same_final
            unit=response['verification'].get('unit','text')
            if unit=='text':
                canonical=lambda v:{'true':'yes','false':'no'}.get(str(v).lower(),str(v).lower())
                differs=canonical(proposed.get('primary_value'))!=canonical(response['verification']['main_value'])
            else:differs=bool(same_final(proposed.get('primary_value'),response['verification']['main_value'],unit,'answer'))
            if differs:raise ValueError('Narrative target differs')
            if not isinstance(proposed.get('text'),str):raise ValueError('Invalid narrative text')
            text=proposed['text'].strip()
            if not text or len(text)>360 or len(text.split())>55 or '|' in text:raise ValueError('Not concise narrative')
            amounts=[]
            def collect(value):
                if isinstance(value,bool):return
                if isinstance(value,(float,int,Decimal)):amounts.append(abs(num(value)))
                elif isinstance(value,dict):
                    for v in value.values():collect(v)
                elif isinstance(value,list):
                    for v in value:collect(v)
            # An alternative plan's amounts must not silently become the
            # explanation of the displayed current plan.
            collect({k:v for k,v in (visuals or {}).items() if k!='options'})
            collect(response['verification']['main_value'])
            for fact in facts.values():
                if str(fact.get('unit') or '').startswith('$'):
                    try:amounts.append(abs(num(fact['value'])))
                    except (ValueError,TypeError,ArithmeticError):pass
            for value in re.findall(r'\$\s*([\d,]+(?:\.\d+)?)',text):
                if not any(abs(num(value.replace(',',''))-n)<=Decimal('.01') for n in amounts):raise ValueError('Unsupported narrative amount')
            raw_suggestions=proposed.get('suggestions',[])
            suggestions=[s.strip() for s in raw_suggestions if isinstance(s,str) and 0<len(s.strip())<=100][:3] if isinstance(raw_suggestions,list) else []
            suggestions=[re.sub(r'\byour\b','my',re.sub(r'\byou\b','I',s,flags=re.I),flags=re.I) for s in suggestions]
            result['narrative']={'text':text,'suggestions':suggestions}
        except (ValueError,TypeError,KeyError,ArithmeticError):pass
    return result


def attach_scoped(response,req):
    """Support a complete deposit schedule without registering a new solver.

    Main remains the answer source. Display a schedule only if its endpoint agrees
    with Main; the existing unavailable-verifier warning remains unchanged.
    """
    import json
    result=copy.deepcopy(response)
    if result.get('status') not in ('ready','conditional'):return result
    result['narrative']={'text':'The calculation uses the amounts and timing you supplied.', 'suggestions':[]}
    facts={a['variable']:a.get('value') for a in req.get('assumptions',[]) if a.get('value') is not None}
    for f in result.get('factors',[]):
        if f.get('role')=='known':facts.setdefault(f['variable'],f.get('value'))
    try:
        entries=facts.get('contribution_entries')
        if isinstance(entries,str):entries=json.loads(entries)
        if not isinstance(entries,list) or len(entries)!=1:return result
        e=entries[0];count=int(e['count']);amount=num(e['amount'])
        if count!=num(e['count']) or not 0<count<=60 or amount<0:return result
        frequency=e['frequency']
        if frequency not in ('weekly','monthly','daily'):return result
        start=num(facts.get('current_savings',facts.get('available_savings')))
        final=num(result['verification']['main_value'])
        if abs(start+amount*count-final)>Decimal('.005'):return result
        period={'weekly':'week','monthly':'month','daily':'day'}[frequency]
        result['visuals']={'kind':'deposits','period':period,'start':rounded(start),'amount':rounded(amount),
                           'timeline':[{'deposit':i,'balance':rounded(start+amount*i)} for i in range(1,count+1)]}
        result['narrative']={'text':f'Your {count} deposits of {money(amount)}, one each {period}, add {money(amount*count)} to your starting {money(start)}.',
                             'suggestions':[f'What if I make {count+1} deposits instead?',f'What if I deposit {money(amount+10)} each {period}?']}
    except (ValueError,TypeError,KeyError,ArithmeticError):pass
    return result


def formula_visuals(model, target, inputs, results, reference, monthly, project):
    """Map the active pipeline's facts and formula outputs to chart data."""
    zero = Decimal(0)
    if model == 'savings_goal':
        start = num(inputs['available_savings'])
        if target == 'projected_savings' and inputs.get('deposit_count') is not None and inputs.get('deposit_amount') is not None:
            count = int(inputs['deposit_count'])
            period = {'weekly': 'week', 'daily': 'day', 'monthly': 'month'}.get(inputs.get('deposit_frequency'))
            amount = num(inputs['deposit_amount'])
            if period and 0 < count <= 60:
                return dict(kind='deposits', period=period, start=rounded(start), amount=rounded(amount),
                            timeline=[dict(deposit=i, balance=rounded(start + amount*i)) for i in range(1, count+1)])
            return None
        months = results.get('months_to_goal') if target == 'months_to_goal' else inputs.get('months')
        if not isinstance(months, (int, float, Decimal)):
            return None
        contribution = results.get('required_monthly_savings') if target == 'required_monthly_savings' else inputs.get('monthly_contribution')
        income, spending = inputs.get('monthly_income'), inputs.get('monthly_spending')
        capacity = num(income) - num(spending) if income is not None and spending is not None else None
        if not months:
            contribution = zero
        elif contribution is None:
            contribution = capacity
        if contribution is None or num(contribution) < 0:
            return None
        return savings(dict(current_savings=start, months=months, target=inputs.get('goal_amount'),
                            monthly_income=income),
                       dict(monthly_savings=contribution, monthly_spending=spending, monthly_surplus=capacity),
                       target, results[target], [], reference, project=project)

    if model != 'budget_cash_flow':
        return None
    before = results['monthly_surplus']
    income, spending = inputs.get('monthly_income'), inputs.get('monthly_spending')
    basis = 'income'
    if income is None or spending is None:
        if before < 0:
            return None
        income, spending, basis = before, zero, 'surplus'
    income, spending = num(income), num(spending)
    entries = []
    for item in inputs.get('expense_items') or []:
        try:
            entries.append(dict(name=item['name'], amount=monthly(item['amount'], item.get('frequency', 'monthly'))))
        except (KeyError, TypeError, ValueError, ArithmeticError):
            entries = []
            break
    now = budget(income, spending, zero, entries, basis) or budget(income, spending, zero, basis=basis)
    visual = dict(kind='recurring', budget_now=now, options=[])
    if target == 'required_spending_reduction':
        cut = results[target]
        if basis == 'income' and cut <= spending:
            visual['budget_after'] = budget(income, spending - cut, zero)
    elif target == 'required_income_increase':
        visual['budget_after'] = budget(income + results[target], spending, zero, entries, basis) or budget(
            income + results[target], spending, zero, basis=basis)
    elif target == 'maximum_additional_spending':
        if before >= num(inputs.get('desired_monthly_surplus', 0)):
            visual['budget_after'] = budget(income, spending, results[target], entries, basis) or budget(
                income, spending, results[target], basis=basis)
    elif 'projected_surplus' in results:
        after = results['projected_surplus']
        changed_income = income + num(inputs.get('income_change', 0))
        changed_spending = max(zero, spending + changed_income - income + before - after)
        extra = changed_spending - spending
        # A cheaper replacement is a lower expense total, not a negative bar.
        updated = (budget(changed_income, spending, extra, entries, basis)
                   or budget(changed_income, spending, extra, basis=basis)) if extra >= 0 else budget(changed_income, changed_spending, zero, basis=basis)
        if changed_income >= 0 and updated and num(updated['left_over']) == num(rounded(after)):
            visual['budget_after'] = updated
        visual['options'] = [
            dict(label='Current budget', current=False, feasible=before >= 0, goal=0, left_each_month=rounded(before)),
            dict(label='With the proposed change', current=True, feasible=after >= 0, goal=rounded(max(zero, extra)),
                 left_each_month=rounded(after), short=rounded(max(zero, -after))),
        ]
    return visual


NUMBER = re.compile(r'(?<![\w.])[+−-]?\d[\d,]*(?:\.\d+)?(?:\s?[kKmM](?=\b))?')


def grounded_story(text, inputs, results, visuals):
    """Check literal figures against supplied evidence, including chart figures."""
    def numbers(value):
        if isinstance(value, (int, float, Decimal)) and not isinstance(value, bool):
            yield num(value)
        elif isinstance(value, str) and re.fullmatch(r'-?\d+(?:\.\d+)?', value):
            yield num(value)
        elif isinstance(value, dict):
            for item in value.values():
                yield from numbers(item)
        elif isinstance(value, list):
            for item in value:
                yield from numbers(item)

    known = set(numbers([inputs, results, visuals]))
    for match in NUMBER.finditer(text.replace('-$', '-').replace('−$', '−')):
        token = match.group().replace(',', '').replace('−', '-').strip().lower()
        scale = {'k': 1000, 'm': 1000000}.get(token[-1], 1)
        figure = num(token[:-1].strip() if scale != 1 else token) * scale
        if not any(abs(figure - x) < Decimal('.005') for x in known):
            return False
    return True


def formula_story(model, target, results, inputs):
    """Safe copy and useful questions if the optional explanation is unavailable."""
    if model == 'savings_goal':
        if target == 'affordability_status':
            short = results['shortfall']
            text = ('More time or a lower price would reduce the gap.' if short and inputs.get('months') else
                    'Only the money available today counts toward this purchase.' if short else
                    'Your available savings and planned contributions together cover the goal.')
        else:
            text = 'This uses the savings you have available and the deposit timing you supplied.'
        if 'deposit_count' in inputs:
            questions = [f'What if I make {int(inputs["deposit_count"]) + 1} deposits?',
                         f'What if I put in {money(num(inputs.get("deposit_amount", 0)) + 10)} each time?']
        elif not inputs.get('months') and target == 'affordability_status':
            questions = ['What if the purchase price is lower?', 'What if I wait before buying it?']
        else:
            questions = [f'What if I have {int(inputs["months"]) + 1} months instead?' if inputs.get('months') is not None else
                         'How much would I need to save each month to reach it sooner?',
                         f'What if my goal is {money(num(inputs.get("goal_amount", 0)) + 100)}?']
            if target == 'projected_savings':
                questions[1] = 'What if I save more each month?'
        return dict(text=text, suggestions=questions)
    if model == 'budget_cash_flow':
        if target in ('required_spending_reduction', 'required_income_increase', 'maximum_additional_spending'):
            goal = num(inputs.get('desired_monthly_surplus', 0))
            surplus = results['monthly_surplus']
            amount = results[target]
            questions = [f'What if I want to save {money(goal + 100)} per month instead?']
            if target == 'required_spending_reduction':
                questions.append(f'What if I increase income instead to save {money(goal)} per month?')
                text = f'That would leave {money(goal)} after expenses if your income stays the same.'
                if not amount:
                    text = 'Your current surplus already meets your savings goal.'
                elif inputs.get('monthly_spending') is None:
                    text += ' Your total expenses would tell us whether a cut that large is possible.'
                elif amount > num(inputs['monthly_spending']):
                    text += ' That exceeds your total spending, so cuts alone cannot reach the goal.'
            elif target == 'required_income_increase':
                questions.append(f'What if I cut spending instead to save {money(goal)} per month?')
                text = (f'At current spending, that would leave {money(goal)} per month for savings.'
                        if amount else 'Your current surplus already meets your savings goal.')
            else:
                questions.append(f'What if a new bill costs {money(amount + 50)} per month?')
                text = (f'The limit leaves {money(goal)} per month after expenses.'
                        if surplus >= goal else f'There is no room for extra spending. You are already {money(goal - surplus)} below your monthly goal.')
            return dict(text=text, suggestions=questions)
        value = results.get('projected_surplus', results['monthly_surplus'])
        text = ('Only the difference between the old and new bills changes your budget.' if inputs.get('replaced_recurring_cost') else
                'This assumes the rest of your budget stays the same.' if 'projected_surplus' in results else
                'This is the money available after the monthly expenses you included.')
        questions = [f'What if I want to save {money(max(Decimal(0), value) + 100)} each month?',
                     f'Would an extra {money(max(Decimal(0), value) + 50)} per month fit?']
        return dict(text=text, suggestions=questions)
    if model == 'bill_split':
        return dict(text='The shares add up to the full bill, with any rounding reconciled to the cent.',
                    suggestions=['What if we split it equally?', 'What if one person already paid the bill?'] if inputs.get('split_method') != 'equal'
                    else ['What if one person already paid the bill?', 'What if we split it by what each person ordered?'])
    payment = inputs.get('monthly_payment') or results.get('required_monthly_payment')
    questions = [f'What if I pay {money(num(payment) + 50)} per month?' if payment is not None else
                 'What monthly payment would clear this in a year?']
    if inputs.get('apr'):
        questions.append('How much interest would I save with a lower APR?')
    return dict(text=('Interest is charged on the balance remaining each month.' if inputs.get('apr') else
                      'With no interest, every payment goes toward the balance.'), suggestions=questions)


def cost_breakdown(items, messages, total):
    """Keep only itemized prices backed by a verbatim quote from the conversation."""
    if not isinstance(items, list):
        return []
    clean = []
    seen = set()
    for item in items[:12]:
        if not isinstance(item, dict):
            continue
        label, quote, amount = (item.get(k) for k in ('item', 'quote', 'amount'))
        if (not isinstance(label, str) or not 0 < len(label.strip()) <= 80
                or not isinstance(quote, str) or not 0 < len(quote.strip()) <= 180
                or not any(isinstance(message, str) and quote.strip() in message for message in messages)
                or not isinstance(amount, (int, float)) or isinstance(amount, bool)):
            continue
        key = label.strip().casefold()
        if key not in quote.casefold():
            continue
        try:
            figures = [num(value.replace(',', '')) * (1000 if suffix else 1)
                       for value, suffix in re.findall(r'(?<![\d-])\$\s?(\d[\d,]*(?:\.\d+)?)([kK]\b)?', quote)]
            if not 0 < num(amount) or not any(num(amount) == figure for figure in figures) or key in seen:
                continue
        except (ValueError, ArithmeticError):
            continue
        seen.add(key)
        clean.append(dict(item=label.strip(), amount=rounded(amount), quote=quote.strip()))
    if total is not None and sum(num(item['amount']) for item in clean) > num(total):
        return []
    return clean
