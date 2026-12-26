# Wandern, allein oder zu zweit, im Bänkli-Spaziergang

**Why:** Two people, often elderly and living in different places, want to meet for a hike with good weather and no unpleasant surprises. One familiar entry is easier than a second feature, so this extends "Spaziergang entdecken".

**Behaviour:** The planner first asks what to do: "Spaziergang ab hier" (generated from the doorstep) or "Wanderung mit Anreise" (signposted). A second start is an optional addition to hikes, so one person has the same choice as two. Both kinds share the order of the options, the suggestion cards, the full map with position and places to eat, and the resumed draft. Hike filters: day (today, or the best of the next seven), duration, steepest 100 m, longest trip, time to change trains, "Höhenangst" and "Mit Hund". Results are ranked by weather (50%), the longer of the two trips (25%), scenery (15%) and benches per hour (10%). Each hike shows its benches as a small drawn trail. Outward and homeward timetables open inside the suggestion.

**Approaches:** Official Wanderland and winter routes were chosen over generating walks near the midpoint: they are signposted, and steepness and drops can be checked in advance. More choice comes from dividing long official stages at stops and from named OpenStreetMap trails; picking hikes by hand yields only a few dozen, and routes generated on the whole path network are not proven hikes. Public transport only, because that allows different start and end points.

**Decisions**
- `scripts/generate_hikes.py` precomputes everything static into `src/features/hikes/hikes.generated.json`. Routes change about once a year, so there is no import job or table.
- Every hike, old or new, spends at most 10% and less than 500 m at a stretch beside a tertiary or larger road, and at most 5% within 300 m of a motorway. At most a third leads through built-up areas, lake promenades excepted. Smaller roads are not counted.
- Sections and local trails also need a lake shore, viewpoint or waterfall, and mostly new ground compared with other hikes of similar length. The card shows these sights.
- Sections keep the pace of the published stage and lead in the direction with less ascent. Times of local trails follow DIN 33466, scaled to the signposted times.
- Forecasts come from the MeteoSwiss local forecast (three daily files), fetched by the web app and kept in memory for one hour.
- At most ten candidates trigger timetable requests: one per person and hike, within the existing daily budget.
- Everyone meets at the chosen time, 10:30 unless changed, and nobody arrives more than an hour early. When that time is too soon today, they meet as soon as both can be there; every hike ends 30 minutes before sunset.
- Mild days (10 to 22 °C) rate best; heat weighs more than cold.
- "Mit Hund" keeps easy routes without known dog bans, rock, ladders or gratings in OpenStreetMap. Missing tags stay unknown, and the interface says so.
- "Höhenangst" keeps easy routes without a fall of 16 m within 20 m beside the path. This is calculated, not checked on site, and the interface says so.
- "Auf der Karte zeigen" gives the route the whole screen, with the walker's own position and places to eat within 200 m. Colour and shape show whether a place is open on the day of the hike; tapping it gives the hours.
- Places to eat come from OpenStreetMap once a week into `food_places` (`import-food-places`), apart from the bench context, so that changes never trigger enrichment. `opening_hours` evaluates the hours, including seasons and national holidays; unreadable or missing hours are shown as unknown.
- Snow-covered summer routes are excluded; winter trails are offered from December to March.
- Drafts keep both kinds side by side, including results, so that a reload on the way does not lose the route. Hikes show when their weather and timetable were fetched and are dropped after their day.

**Not included:** driving, live closures, generated hikes, booking or sharing.
