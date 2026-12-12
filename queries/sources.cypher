MATCH (source:SourceRelease)
RETURN source.id AS file, source.url AS download, source.sha256 AS sha256, source.bytes AS bytes
ORDER BY file
