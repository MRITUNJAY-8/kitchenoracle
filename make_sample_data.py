"""Makes the sample data for KitchenOracle: an imaginary restaurant, not a real one.
Run:  python3 make_sample_data.py     (same seed = same files every time)
"""
import csv, math, os, random
from datetime import date, timedelta

random.seed(2026)
START, END = date(2024, 12, 1), date(2026, 12, 23)
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sample_data")

# item: (category, minutes to prepare, usual weekday orders in Breakfast, Lunch, Evening, Dinner)
MENU = {
    "Masala Dosa":        ("South Indian", 8,  (14, 6, 5, 6)),
    "Idli Sambar":        ("South Indian", 5,  (13, 3, 3, 3)),
    "Poha":               ("Breakfast",    6,  (11, 1, 3, 1)),
    "Aloo Paratha":       ("Breakfast",    9,  (10, 4, 2, 4)),
    "Veg Thali":          ("Meals",        12, (0, 16, 2, 12)),
    "Chicken Biryani":    ("Meals",        15, (0, 14, 4, 17)),
    "Paneer Butter Masala": ("Meals",      12, (0, 8, 2, 13)),
    "Butter Naan":        ("Meals",        4,  (0, 12, 3, 20)),
    "Paneer Wrap":        ("Snacks",       7,  (3, 9, 10, 7)),
    "Samosa":             ("Snacks",       5,  (6, 5, 18, 4)),
    "Pav Bhaji":          ("Snacks",       8,  (1, 6, 13, 9)),
    "Veg Momos":          ("Snacks",       8,  (0, 4, 12, 8)),
    "Masala Chai":        ("Drinks",       4,  (20, 7, 22, 5)),
    "Cold Coffee":        ("Drinks",       3,  (4, 8, 10, 5)),
    "Sweet Lassi":        ("Drinks",       3,  (3, 9, 5, 6)),
    "Gulab Jamun":        ("Desserts",     3,  (0, 6, 4, 11)),
}
HOURS = {"Breakfast": (7, 11), "Lunch": (11, 15), "Evening": (15, 19), "Dinner": (19, 23)}
PEAK = {"Breakfast": 8.75, "Lunch": 13.25, "Evening": 17.25, "Dinner": 20.75}
WEEKDAY = [0.94, 0.95, 0.98, 1.00, 1.13, 1.28, 1.24]                    # Monday ... Sunday
MONTH = [1.02, 1.00, 0.98, 0.96, 0.94, 0.97, 0.95, 0.98, 0.97, 1.06, 1.08, 1.09]
HOLIDAYS = {(1, 26), (8, 15), (12, 25)}
FESTIVALS = {date(2025, 3, 14): "Holi", date(2026, 3, 4): "Holi", date(2025, 10, 20): "Diwali", date(2026, 11, 8): "Diwali"}


def poisson(mean):
    limit, k, p = math.exp(-mean), 0, 1.0
    while True:
        p *= random.random()
        if p <= limit:
            return k
        k += 1


def main():
    os.makedirs(OUT, exist_ok=True)
    orders, prep, calendar, past, day = [], [], [], {}, START
    while day <= END:
        festival = FESTIVALS.get(day)
        holiday = bool(festival) or (day.month, day.day) in HOLIDAYS
        promo = not holiday and random.random() < 0.08
        event = not holiday and random.random() < 0.05
        calendar.append([day, day.strftime("%A"), int(day.weekday() >= 5), int(holiday), festival or "None", int(promo), int(event)])
        busy = WEEKDAY[day.weekday()] * MONTH[day.month - 1] * random.gauss(1, 0.07)   # some days are just busier
        busy *= (1.25 if holiday else 1) * (1.30 if festival else 1) * (1.20 if promo else 1) * (1.18 if event else 1)
        for i, period in enumerate(HOURS):
            for item, (category, minutes, usual) in MENU.items():
                boost = 1.25 if festival and category == "Desserts" else 1
                demand = poisson(usual[i] * busy * boost) if usual[i] else 0
                # Staff rule: average of the last 4 same weekdays + 20%, rounded up to an even number
                key = (item, period, day.weekday())
                seen = past.setdefault(key, [])
                guess = sum(seen[-4:]) / len(seen[-4:]) if seen else usual[i]
                made = math.ceil(guess * 1.2 / 2) * 2
                seen.append(demand)
                if usual[i]:
                    sold = min(made, demand)
                    prep.append([day, period, item, category, made, sold, minutes, made - sold])
                left = demand
                while left:
                    n = min(left, random.choices([1, 2, 3, 4], [50, 32, 11, 7])[0])
                    left -= n
                    low, high = HOURS[period]
                    t = min(max(random.gauss(PEAK[period], 0.9), low), high - 0.02)
                    channel = random.choices(["Counter", "Takeaway", "Delivery"], [45, 25, 30])[0]
                    orders.append([day, f"{int(t):02d}:{int(t % 1 * 60):02d}", period, item, category, n, channel])
        day += timedelta(days=1)

    def save(name, head, rows):
        with open(os.path.join(OUT, name), "w", newline="") as f:
            w = csv.writer(f, lineterminator="\n"); w.writerow(head); w.writerows(rows)
        print(name, len(rows), "rows")
    save("orders.csv", ["Date", "Time", "Time_Period", "Menu_Item", "Item_Category", "Quantity_Ordered", "Order_Channel"], orders)
    save("menu_preparation.csv", ["Date", "Time_Period", "Menu_Item", "Item_Category", "Quantity_Prepared", "Quantity_Sold", "Preparation_Time_Minutes", "Unsold_Quantity"], prep)
    save("calendar.csv", ["Date", "Day_Of_Week", "Is_Weekend", "Is_Holiday", "Festival", "Promotion_Active", "Local_Event"], calendar)


if __name__ == "__main__":
    main()
