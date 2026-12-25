# 🔮 KitchenOracle: Restaurant Demand Planner

KitchenOracle studies past restaurant orders and suggests **when a rush is coming, what to cook, and how much**.
It runs fully in the browser: no server code, no API key, no login.

**Live website:** https://kitchenoracle.vercel.app
**How it works:** https://kitchenoracle.vercel.app/architecture.html

## Files
| File | What it is |
|---|---|
| `index.html` | The main page (layout and design) |
| `app.js` | The brain: checks the data, learns patterns, predicts, tests itself, draws charts |
| `effects.js`, `effects.css` | The looks: particles, scroll animations and colours (switch them off with the ✨ button) |
| `architecture.html` | Step-by-step explanation of how the app works |
| `sample_data/` | Made-up sample data: orders, menu preparation, calendar |
| `make_sample_data.py` | The small program that invented the sample data |

## Run it on your own computer
Open Terminal in this folder and run:

```
python3 -m http.server 8000
```

Then open http://localhost:8000 in your browser.
(Double-clicking `index.html` won't load the sample data, because browsers block that.)

## Use your own data
Upload three CSV files on the main page. They stay in your browser.

| File | Must have | Useful extras |
|---|---|---|
| orders | Date, Time_Period, Menu_Item | Quantity_Ordered, Time, Item_Category, Order_Channel |
| menu preparation | Date, Time_Period, Menu_Item, Quantity_Prepared | Unsold_Quantity, Quantity_Sold, Preparation_Time_Minutes |
| calendar | Date | Is_Holiday, Festival, Promotion_Active, Local_Event |

You need at least 14 days of orders, and 56 days before the app can test itself.

## About the sample data
**It is made up.** `make_sample_data.py` invents an imaginary Indian restaurant with 16 menu items, from December 2024 to December 2026.
No real restaurant, customer or company data is included.

## Results on the made-up data
Tested on the last 60 days, which the tested model never learned from. "Balanced" is the default setting.

| Plan | Units wasted | Units short |
|---|---|---|
| Pretend staff's plan | 11,133 | 1,634 (5% of demand) |
| Simple weekday/weekend average | 6,018 | 3,047 (9%) |
| KitchenOracle, Balanced | 8,645 | 1,793 (6%) |
| KitchenOracle, Very safe | 14,950 | 562 (2%) |

It was 89% accurate on total orders and 74% for single items.
These numbers show that the app works. They do **not** prove savings in a real kitchen.

## Limits
- Less waste usually comes with more shortages. The Safety level sets the balance.
- It has not been tested in a real restaurant yet.
- Uploaded files are forgotten when the page is refreshed.
