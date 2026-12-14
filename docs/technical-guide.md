
## Urban draw-and-analyse flow
/urban exposes only the place cascade, Draw, and urban results. Saving a drawn shape calls POST /api/urban/areas (validated, unique-named, fixed construction/road classes), then POST /api/urban/analyze without dates. The analyze route selects automatic dates when omitted via /api/urban/dates (latest clear 60-day AFTER; same-season last-year BEFORE +/-20 then +/-45, else six months +/-20) and processes UINT16 single-day SIMPLE requests at native 10 m. Events store evidence.engine = urban-v1 and only builtup_increase/road_candidate. Results reload through the urban-results-updated event.


### Urban flow part 2
- First /urban area selection auto-opens Draw once via FiltersPanel; later selections only fit, Draw area here remains.
- UrbanProgressPanel polls /api/urban/progress every 2 s, shows six stages/elapsed/error/Retry. ShapeCard dispatches urban-analysis-start.
- Areas tab has Analyse again and Advanced clear-date dropdowns via /api/urban/clear-dates; same dates rejected.
- Event drawer has Open swipe on map; UrbanEventSwipe uses two synced secondary maps with cached watch-area imagery, event outline, divider, composite selector and Exit/Esc.
- Setup cleans events lacking evidence.engine=urban-v1 and re-analyses urban areas sequentially with cancel.


### Urban finish status (cron branch)
Blocked: the scheduler->urban-engine extraction was not completed. PR #57 is still open and not merged into main; this branch was based on eat/urban-draw-flow-2 to retain that work. No new screenshots or real Jaipur run were produced. Next/Previous cursor wiring and wiring tests remain unfinished.

