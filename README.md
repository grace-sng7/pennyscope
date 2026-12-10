# PennyScope

PennyScope is an interactive financial decision tool for college students. Ask a question in plain language, inspect the numbers in the Working Sheet, and use What If controls to see how a change affects the result.

Created by Phoebe Lin, Grace Sng, Sivani Adavi, and Iris Yin for Human AI Interaction at Carnegie Mellon University.

## Project Materials

* [Live prototype](https://pennyscope.vercel.app/)
* [Demo video](https://youtu.be/FNUdkQ2IGdk)
* [Final presentation](https://docs.google.com/presentation/d/1TrZ03fphZQVqWq7CjcqWV99RpfWuzAsF6cinCBrg6WQ/edit)
* [User testing questionnaire](https://docs.google.com/forms/d/e/1FAIpQLSfKh1Rt-vUFCN-_9-mh3TuVgMu0aJw7J56aKkCByTpaJI1w5A/viewform?usp=dialog)
* [Application source code](original_app/)

## Try It

Ask: “I have $300 saved for a $900 laptop. I want to buy it in three months and can save $250 per month. Am I on track?”

Check which numbers PennyScope used in the Working Sheet. Then change the deadline to two months or ask how much you would need to save each month.

## Supported Financial Models

| Model | Example |
| --- | --- |
| Budget & Cash Flow | If my rent goes up by $200, how much will I have left each month? |
| Savings & Affordability | How much do I need to save each month to buy a laptop by March? |
| Bill Splitting | I paid $90 for dinner for three people. Who owes whom? |
| Debt Repayment | How long will it take to pay off $1,000 at 12% APR if I pay $100 each month? |

## How It Works

DeepSeek V3, served through Amazon Bedrock, interprets the question, selects a financial model and calculation target, and extracts the relevant inputs. The FastAPI backend checks for missing values. For supported calculations, the Python formula library computes the result. The Next.js and React interface displays the answer, an editable Working Sheet, and a chart when relevant.

The team developed PennyScope during the course using standard Next.js scaffolding. The application is deployed on Vercel.

## Run Locally

The application source is in [`original_app/`](original_app/). To start the frontend:

    cd original_app
    npm ci
    npm run dev

Open `http://localhost:3000`. For the FastAPI backend, model credentials, and live integration settings, follow the [integration instructions](original_app/INTEGRATION.md). For deployment configuration, see the [Vercel deployment guide](VERCEL_DEPLOYMENT.md).

## Evaluation

The team evaluated 30 scenarios across the four financial models. PennyScope completed 26 of 30 overall and 26 of the 28 scenarios supported by the calculator. All four unsuccessful scenarios were in Budget & Cash Flow.

In a separate pilot with three students, all three selected the main answer and Working Sheet as helpful and described the main response as a little too long. The feedback informed a shorter answer format with expandable calculation steps.
