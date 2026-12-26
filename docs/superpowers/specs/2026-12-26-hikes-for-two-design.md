# Wandern zu zweit im Bänkli-Spaziergang

**Why:** Two people, often elderly and living in different places, want to meet for a hike with good weather and no unpleasant surprises. One familiar entry is easier than a second feature, so this extends "Spaziergang entdecken".

**Behaviour:** Adding a second start switches the planner from generated walks to signposted hikes. Filters: day (or the best of the next seven), duration, steepest 100 m, and "Höhenangst". Results are ranked by weather (60%), the longer of the two trips (30%) and benches per hour (10%). Each hike shows its benches as a small drawn trail. Outward and homeward trips open the existing journey planner. A single walker sees no change apart from the new button.

**Approaches:** Official Wanderland and winter routes were chosen over generating walks near the midpoint: they are signposted, and steepness and drops can be checked in advance. Public transport only, because that allows different start and end points.

**Decisions**
- `scripts/generate_hikes.py` precomputes everything static into `src/features/hikes/hikes.generated.json`. Routes change about once a year, so there is no import job or table.
- Forecasts come from the MeteoSwiss local forecast (three daily files), fetched by the web app and kept in memory for one hour.
- Only the best five candidates trigger timetable requests: one per person and hike, within the existing daily budget.
- "Höhenangst" keeps easy routes without a fall of 16 m within 20 m beside the path. This is calculated, not checked on site, and the interface says so.
- Snow-covered summer routes are excluded; winter trails are offered from December to March.
- Drafts keep the entries, not the results, because forecasts age.

**Not included:** driving, live closures, generated hikes, booking or sharing.
