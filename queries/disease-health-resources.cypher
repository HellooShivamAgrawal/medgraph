MATCH (:Disease {id: $disease})-[b:INDEXED_HEALTH_TOPIC]->(t:MedlineTopic {language: $language})
      -[e:LISTS_RESOURCE]->(r:MedlineResource)
RETURN t.title AS topic, b.mesh_descriptor AS mesh, e.category AS category,
       r.title AS title, r.publisher AS publisher, r.url AS url
ORDER BY topic, e.position
