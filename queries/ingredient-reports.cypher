MATCH (i:RxNormIngredient {id: $ingredient})<-[m:INGREDIENT_NAME_MATCH]-(f:FaersIngredient)
      -[r:REPORTED_WITH_REACTION]->(t:FaersReaction)
RETURN i.name AS ingredient, f.name AS reported_ingredient, m.method AS name_match,
       t.name AS reaction, r.report_count AS reports, r.role AS role, r.release_id AS release
ORDER BY reports DESC, reaction LIMIT 20
