
## Urban draw-and-analyse flow
/urban exposes only the place cascade, Draw, and urban results. Saving a drawn shape calls POST /api/urban/areas (validated, unique-named, fixed construction/road classes), then POST /api/urban/analyze without dates. The analyze route selects automatic dates when omitted via /api/urban/dates (latest clear 60-day AFTER; same-season last-year BEFORE +/-20 then +/-45, else six months +/-20) and processes UINT16 single-day SIMPLE requests at native 10 m. Events store evidence.engine = urban-v1 and only builtup_increase/road_candidate. Results reload through the urban-results-updated event.

