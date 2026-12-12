"""Fixed four-way source lookups. Keys were transcribed from the source files
and normalized import tables before running any of the three systems.

Each case gives the query inputs, expected option, and the question shown to
the language model. The other three answers in its family are distractors.
The database queries receive only inputs. Neither receives the answer key.
"""
from typing import NamedTuple


class Family(NamedTuple):
    topic: str
    hops: int  # Relationships traversed, independent of source count
    cypher: str
    sql: tuple  # Ordered (database, SQL) steps. {} binds the previous step's output.
    cases: tuple


MAPPED = ("MONDO", "SELECT source_id FROM exact_match WHERE disease IN ({})")
FINDING = ("HPO", "SELECT name FROM phenotype WHERE id IN ({})")
POSITIVE = ("HPOA", "SELECT hp FROM annotation WHERE source_id IN ({}) AND aspect='P' AND qualifier=''")
ANNOTATION = """
    MATCH (d:Disease {id:$key})-[:EXACT_MATCH]->(:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)
"""
TOPIC = ("MONDO", "SELECT mesh FROM descriptor WHERE disease IN ({})")
RX = ("RxNorm", "SELECT normalized FROM ingredient WHERE id IN ({})")
PRIME = (("PrimeKG", "SELECT disease FROM indication WHERE normalized IN ({})"),
         ("MONDO", "SELECT name FROM disease WHERE id IN ({})"))

FAMILIES = [
    Family("Finding hierarchy", 1, """
        MATCH (:Phenotype {id:$key})-[:IS_A]->(p:Phenotype) RETURN p.name
    """, (("HPO", "SELECT name FROM parent JOIN phenotype ON id=broader WHERE child IN ({})"),), (
        ("HP:0000458", "Abnormality of the sense of smell", "Where does HPO place anosmia in its hierarchy?"),
        ("HP:0001279", "Loss of consciousness", "Which of these is a direct parent of syncope in HPO?"),
        ("HP:0002900", "Abnormal circulating potassium concentration", "Which broader laboratory finding sits directly above hypokalemia in HPO?"),
        ("HP:0001513", "Increased body weight", "Under which heading does HPO group obesity?"),
    )),
    Family("Disease hierarchy", 1, """
        MATCH (:Disease {id:$key})-[:DISEASE_IS_A]->(p:Disease) RETURN p.name
    """, (("MONDO", "SELECT name FROM parent JOIN disease ON id=broader WHERE child IN ({})"),), (
        ("MONDO:0004976", "motor neuron disorder", "Which MONDO category directly includes amyotrophic lateral sclerosis?"),
        ("MONDO:0005011", "inflammatory bowel disease", "Where would I find Crohn disease one level up in MONDO?"),
        ("MONDO:0005136", "vector-borne disease", "Which of these classes is a parent of malaria in MONDO?"),
        ("MONDO:0005133", "endometrial disorder", "Which direct parent does MONDO record for endometriosis?"),
    )),
    Family("Direct disease features", 1, """
        MATCH (:Disease {id:$key})-[a:MONDO_PHENOTYPE_RELATION]->(p:Phenotype)
        WHERE a.predicate='disease_has_feature' RETURN p.name
    """, (("MONDO", "SELECT hp FROM feature WHERE disease IN ({})"), FINDING), (
        ("MONDO:0002442", "Arrhythmia", "Which HPO feature does MONDO explicitly link to long QT syndrome?"),
        ("MONDO:0005377", "Proteinuria", "Which finding is a direct MONDO feature of nephrotic syndrome?"),
        ("MONDO:0002647", "Hoarse voice", "What change does MONDO list as a feature of laryngitis?"),
        ("MONDO:0001517", "Bloody diarrhea", "Which of these findings has a direct MONDO feature link from dysentery?"),
    )),
    Family("Inheritance annotations", 2, ANNOTATION + """
        WHERE a.aspect='I' AND a.qualifier IS NULL RETURN p.name
    """, (MAPPED, ("HPOA", "SELECT hp FROM annotation WHERE source_id IN ({}) AND aspect='I' AND qualifier=''"), FINDING), (
        ("MONDO:0010200", "Autosomal recessive inheritance", "Which inheritance pattern is recorded for Wilson disease in HPOA?"),
        ("MONDO:0007739", "Autosomal dominant inheritance", "How is Huntington disease inherited according to the linked HPOA records?"),
        ("MONDO:0010679", "X-linked recessive inheritance", "What mode of inheritance is annotated for Duchenne muscular dystrophy?"),
        ("MONDO:0010383", "X-linked dominant inheritance", "Which HPOA inheritance term appears for fragile X syndrome?"),
    )),
    Family("Positive annotations", 2, ANNOTATION + """
        WHERE a.aspect='P' AND a.qualifier IS NULL RETURN DISTINCT p.name
    """, (MAPPED, POSITIVE, FINDING), (
        ("MONDO:0009061", "Bronchiectasis", "Which lung finding is positively annotated for cystic fibrosis?"),
        ("MONDO:0007037", "Trident hand", "Which hand finding does HPOA record for achondroplasia?"),
        ("MONDO:0009688", "Ptosis", "Which eye finding is in the HPOA records for myasthenia gravis?"),
        ("MONDO:0019019", "Blue sclerae", "Which finding is linked to osteogenesis imperfecta by a positive HPOA annotation?"),
    )),
    Family("Explicit negative annotations", 2, ANNOTATION + """
        WHERE a.aspect='P' AND a.qualifier='NOT' RETURN DISTINCT p.name
    """, (MAPPED, ("HPOA", "SELECT hp FROM annotation WHERE source_id IN ({}) AND aspect='P' AND qualifier='NOT'"), FINDING), (
        ("MONDO:0010100", "Hepatosplenomegaly", "Which finding carries an explicit NOT annotation for Tay-Sachs disease?"),
        ("MONDO:0012669", "Neurofibroma", "Which feature did an HPOA curator explicitly negate for Legius syndrome?"),
        ("MONDO:0019524", "Hypertension", "Which term is marked NOT on a Bartter syndrome type 4 record?"),
        ("MONDO:0009379", "Pruritus", "Which of these has a negative HPOA assertion for Rotor syndrome?"),
    )),
    Family("Two findings together", 3, """
        MATCH (:Phenotype {id:$key})<-[a:ANNOTATED_WITH]-(s:SourceDisease)-[b:ANNOTATED_WITH]->(:Phenotype {id:$other})
        WHERE a.aspect='P' AND a.qualifier IS NULL AND b.aspect='P' AND b.qualifier IS NULL
        MATCH (d:Disease)-[:EXACT_MATCH]->(s) RETURN DISTINCT d.name
    """, (("HPOA", """SELECT source_id FROM annotation WHERE hp IN ({}) AND aspect='P' AND qualifier=''
                       GROUP BY source_id HAVING count(DISTINCT hp)=2"""),
          ("MONDO", "SELECT name FROM exact_match JOIN disease ON disease.id=exact_match.disease WHERE source_id IN ({})")), (
        (("HP:0001279", "HP:0001663"), "Brugada syndrome", "Which condition has both syncope and ventricular fibrillation on one HPOA record?"),
        (("HP:0011501", "HP:0000790"), "Alport syndrome", "Which MONDO condition has a source recording both anterior lenticonus and hematuria?"),
        (("HP:0000613", "HP:0002861"), "xeroderma pigmentosum", "Where do melanoma and photophobia appear together in HPOA?"),
        (("HP:0009721", "HP:0009717"), "tuberous sclerosis", "Which condition has a source with both shagreen patch and cortical tubers?"),
    )),
    Family("Synthetic condition codes", 0, """
        MATCH (c:SyntheticCondition {id:$key}) RETURN toUpper(c.icd10)
    """, (("DDXPlus", "SELECT upper(code) FROM condition WHERE id IN ({})"),), (
        ("Acute otitis media", "H66.90", "Which ICD code is stored for acute otitis media in DDXPlus?"),
        ("Chagas", "B57", "What code does the synthetic DDXPlus dictionary give Chagas?"),
        ("Atrial fibrillation", "I48.91", "How does DDXPlus code atrial fibrillation?"),
        ("Inguinal hernia", "K40", "Which code accompanies inguinal hernia in the synthetic dictionary?"),
    )),
    Family("Synthetic interview questions", 1, """
        MATCH (:SyntheticCondition {id:$key})-[r:DDX_HAS_EVIDENCE]->(e:Evidence)
        WHERE r.role='symptoms' RETURN e.question
    """, (("DDXPlus", "SELECT question FROM symptom JOIN evidence ON evidence.id=symptom.evidence WHERE condition IN ({})"),), (
        ("Cluster headache", "Do you feel that your eyes produce excessive tears?", "Which symptom question appears under cluster headache in DDXPlus?"),
        ("Panic attack", "Do you feel anxious?", "Which question belongs to the synthetic panic attack interview?"),
        ("Guillain-Barré syndrome", "Do you feel weakness in both arms and/or both legs?", "What does DDXPlus ask about for Guillain-Barré syndrome?"),
        ("Acute dystonic reactions", "Do you have trouble keeping your tongue in your mouth?", "Which clue does the DDXPlus dictionary associate with acute dystonic reactions?"),
    )),
    Family("Interview terminology", 1, """
        MATCH (:Evidence {id:$key})-[:ASKS_ABOUT]->(p:Phenotype) RETURN p.name
    """, (("DDXPlus", "SELECT hp FROM subject WHERE evidence IN ({})"), FINDING), (
        ("E_45", "Hemoptysis", "Which HPO term matches the DDXPlus question about coughing up blood?"),
        ("E_52", "Diplopia", "What is the HPO name for double vision in the DDXPlus crosswalk?"),
        ("E_144", "Myalgia", "Which HPO subject is linked to the interview question about diffuse muscle pain?"),
        ("E_194", "Stridor", "How does the crosswalk label a high-pitched sound when breathing in?"),
    )),
    Family("Synthetic training counts", 1, """
        MATCH (:SyntheticCondition {id:$key})-[r:DDX_TRAIN_RATE]->(:Evidence {id:$other}) RETURN r.observed_yes
    """, (("DDXPlus", "SELECT n FROM training WHERE condition=? AND evidence=?"),), (
        (("Bronchiectasis", "E_45"), "11077", "How many DDXPlus bronchiectasis training cases recorded coughing up blood?"),
        (("Influenza", "E_144"), "18574", "How many synthetic influenza training cases included diffuse muscle pain?"),
        (("Ebola", "E_91"), "358", "In DDXPlus training, how many Ebola cases reported fever?"),
        (("Pneumonia", "E_201"), "21329", "How often was cough recorded in the synthetic pneumonia training cases?"),
    )),
    Family("ICD-10-CM descriptions", 0, """
        MATCH (c:CodingEntry {code:$key}) RETURN c.title
    """, (("ICD-10-CM", "SELECT title FROM coding WHERE code IN ({})"),), (
        ("I10", "Essential (primary) hypertension", "What is the FY2027 ICD-10-CM title for I10?"),
        ("M32.14", "Glomerular disease in systemic lupus erythematosus", "What does M32.14 describe in ICD-10-CM?"),
        ("R17", "Unspecified jaundice", "Which descriptor belongs to ICD-10-CM R17?"),
        ("M34.82", "Systemic sclerosis with myopathy", "Which title is attached to ICD-10-CM M34.82 in the pilot?"),
    )),
    Family("Public health topics", 1, """
        MATCH (:Disease {id:$key})-[:INDEXED_HEALTH_TOPIC]->(t:MedlineTopic {language:'English'}) RETURN t.title
    """, (TOPIC, ("MedlinePlus", "SELECT title FROM topic WHERE mesh IN ({})")), (
        ("MONDO:0005077", "Whooping Cough", "Which English MedlinePlus topic shares a MeSH descriptor with pertussis?"),
        ("MONDO:0008171", "Kidney Stones", "Where does the MedlinePlus topic link for nephrolithiasis lead?"),
        ("MONDO:0007186", "GERD", "Which MedlinePlus title is indexed for gastroesophageal reflux disease?"),
        ("MONDO:0005578", "Arthritis", "Which English health topic matches the MONDO term arthritic joint disease?"),
    )),
    Family("Resource publishers", 2, """
        MATCH (:Disease {id:$key})-[:INDEXED_HEALTH_TOPIC]->(:MedlineTopic {language:'English'})
              -[r:LISTS_RESOURCE]->(s:MedlineResource) WHERE r.position=1 RETURN s.publisher
    """, (TOPIC, ("MedlinePlus", "SELECT publisher FROM topic JOIN listing ON topic.id=listing.topic WHERE mesh IN ({}) AND position=1")), (
        ("MONDO:0004979", "Centers for Disease Control and Prevention", "Who published the first resource on the MedlinePlus asthma page?"),
        ("MONDO:0005105", "National Cancer Institute", "Who is credited for the first listing under melanoma on MedlinePlus?"),
        ("MONDO:0005393", "Arthritis Foundation", "Which publisher heads the resource list on the English MedlinePlus gout topic?"),
        ("MONDO:0005296", "Food and Drug Administration", "Who supplied the first resource on the MedlinePlus sleep apnea page?"),
    )),
    Family("Genetics cross-references", 1, """
        MATCH (:Disease {id:$key})-[:HAS_GENETICS_REFERENCE]->(t:MedlineTopic) RETURN t.title
    """, (("MONDO", "SELECT omim FROM pointer WHERE disease IN ({})"),
          ("MedlinePlus Genetics", "SELECT title FROM genetics WHERE omim IN ({})")), (
        ("MONDO:0009255", "Galactosemia", "Which MedlinePlus Genetics summary connects to galactokinase deficiency by OMIM?"),
        ("MONDO:0010564", "Color vision deficiency", "Under which Genetics page does red-green color blindness appear?"),
        ("MONDO:0017694", "Pompe disease", "Which Genetics title links to infantile glycogen storage disease due to acid maltase deficiency?"),
        ("MONDO:0005575", "Lynch syndrome", "Which of these Genetics summaries has an OMIM pointer shared with colorectal cancer?"),
    )),
    Family("Genetics and findings", 3, """
        MATCH (:MedlineTopic {id:$key})<-[:HAS_GENETICS_REFERENCE]-(:Disease)
              -[:EXACT_MATCH]->(:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)
        WHERE a.aspect='P' AND a.qualifier IS NULL RETURN DISTINCT p.name
    """, (("MedlinePlus Genetics", "SELECT omim FROM genetics WHERE id IN ({})"),
          ("MONDO", "SELECT source_id FROM pointer JOIN exact_match USING(disease) WHERE omim IN ({})"), POSITIVE, FINDING), (
        ("genetics:20522", "Musty odor", "Which HPOA finding is reachable from the Genetics summary for phenylketonuria via MONDO?"),
        ("genetics:20439", "Target cells", "From the sickle cell disease Genetics page, which blood finding appears in linked annotations?"),
        ("genetics:20442", "Freckling", "Which skin finding is recorded for the MONDO match to the neurofibromatosis type 1 Genetics page?"),
        ("genetics:20626", "Bruxism", "Which HPOA finding appears through the MONDO link from the Rett syndrome Genetics summary?"),
    )),
    Family("Indian catalog prices", 0, """
        MATCH (p:PackListing {id:$key}) RETURN p.mrp
    """, (("PMBI", "SELECT mrp FROM catalog WHERE id IN ({})"),), (
        ("PMBI:254", "13.13", "What MRP in rupees does the PMBI snapshot show for promethazine syrup, code 254?"),
        ("PMBI:832", "14.75", "What is the listed rupee price for chlorthalidone tablets under PMBI code 832?"),
        ("PMBI:1676", "187.5", "How much in rupees is the lactitol and ispaghula pack listed for under PMBI code 1676?"),
        ("PMBI:9019", "155", "Which rupee MRP is printed for the large tubular anklet, PMBI code 9019?"),
    )),
    Family("Indian brand descriptions", 0, """
        MATCH (p:PackListing {id:$key}) RETURN p.generic
    """, (("Sun India", "SELECT generic FROM catalog WHERE id IN ({})"),), (
        ("Sun:1:18", "EDARAVONE", "What generic name appears for Aravon injection 20 ml in the Sun India catalog?"),
        ("Sun:8:26", "RIZATRIPTAN", "Which ingredient is listed for Rizanet 5 mg in the Sun India table?"),
        ("Sun:24:26", "FEBUXOSTAT", "What generic description does Sun India give Febutaz 80 mg tablets?"),
        ("Sun:27:19", "CABERGOLINE", "Which generic is printed for Cabgolin 0.25 mg on page 27 of the Sun India catalog?"),
    )),
    Family("Brand to disease links", 3, """
        MATCH (:PackListing {id:$key})-[:MENTIONS_INGREDIENT_NAME]->(:RxNormIngredient)
              -[:RXNORM_CANDIDATE_FOR]->(:PrimeDrug)-[:PRIMEKG_INDICATION]->(d:Disease) RETURN d.name
    """, (("Sun India", "SELECT lower(generic) FROM catalog WHERE id IN ({})"),
          ("RxNorm", "SELECT normalized FROM ingredient WHERE normalized IN ({})"), *PRIME), (
        ("Sun:19:30", "type 2 diabetes mellitus", "Following the named ingredient in Riomet OD 850 mg through RxNorm, which PrimeKG indication appears?"),
        ("Sun:34:9", "overactive bladder", "Which PrimeKG indication links to the ingredient named for Soliten 5 mg?"),
        ("Sun:30:30", "vasomotor rhinitis", "From the Teczine 10 mg listing, which disease does the RxNorm name match reach in PrimeKG indications?"),
        ("Sun:4:10", "adult-onset myasthenia gravis", "Which PrimeKG indication is connected to Gravitor 180 mg SR by ingredient name?"),
    )),
    Family("Ingredient to disease links", 2, """
        MATCH (:RxNormIngredient {id:$key})-[:RXNORM_CANDIDATE_FOR]->(:PrimeDrug)
              -[:PRIMEKG_INDICATION]->(d:Disease) RETURN d.name
    """, (RX, *PRIME), (
        ("RXNORM:11289", "pulmonary embolism", "Which MONDO disease has a PrimeKG indication link from the RxNorm name match for warfarin?"),
        ("RXNORM:281", "herpes zoster", "What appears among the PrimeKG indications linked to acyclovir?"),
        ("RXNORM:25480", "restless legs syndrome", "Which indication is recorded for the gabapentin name match in PrimeKG?"),
        ("RXNORM:4450", "oral candidiasis", "Which disease is linked by a PrimeKG indication to the RxNorm name fluconazole?"),
    )),
    Family("FDA co-reporting", 2, """
        MATCH (:RxNormIngredient {id:$key})<-[:INGREDIENT_NAME_MATCH]-(:FaersIngredient)
              -[r:REPORTED_WITH_REACTION]->(t:FaersReaction)
        RETURN t.name AS term, r.report_count AS n ORDER BY n DESC, term LIMIT 1
    """, (RX, ("FDA AEMS", "SELECT term FROM report WHERE ingredient IN ({}) ORDER BY n DESC, term LIMIT 1")), (
        ("RXNORM:1991302", "Nausea", "Which term was co-reported most often with primary-suspect semaglutide in the Q3 2026 FDA snapshot?"),
        ("RXNORM:83367", "Myalgia", "What tops the Q3 2026 FDA co-report list for atorvastatin as a primary suspect?"),
        ("RXNORM:1876376", "Pruritus", "Which term has the most reports alongside primary-suspect dupilumab in FDA Q3 2026?"),
        ("RXNORM:5640", "Acute kidney injury", "Which term occurs most often with ibuprofen as a primary suspect in the Q3 2026 FDA extract?"),
    )),
    Family("Historical ATC codes", 1, """
        MATCH (:SiderConcept {id:$key})-[:ATC_CODE_IN_SIDER]->(c:AtcCode) RETURN c.code
    """, (("SIDER", "SELECT code FROM classification WHERE drug IN ({})"),), (
        ("CID100003016", "N05BA01", "Which ATC code does the SIDER 4.1 archive list for diazepam?"),
        ("CID100003440", "C03CA01", "What is the archived ATC classification for furosemide in SIDER?"),
        ("CID100004603", "J05AH02", "Which ATC entry is linked to oseltamivir in the historical SIDER data?"),
        ("CID100003957", "R06AX13", "How does SIDER 4.1 code loratadine in its ATC list?"),
    )),
    Family("Historical label mentions", 1, """
        MATCH (:SiderConcept {id:$key})-[:LABEL_INDICATION_MENTION]->(t:SiderConcept) RETURN DISTINCT t.name
    """, (("SIDER", "SELECT DISTINCT term FROM mention WHERE drug IN ({})"),), (
        ("CID100005358", "Migraine", "Which indication term appears in the archived SIDER records for sumatriptan?"),
        ("CID100005291", "Chronic myeloid leukaemia", "Which phrase was extracted as an indication mention for imatinib in SIDER?"),
        ("CID100002083", "Bronchospasm", "Which term does SIDER link to salbutamol through an indication mention?"),
        ("CID100004594", "Heartburn", "Which indication word appears in the historical omeprazole label data from SIDER?"),
    )),
    Family("ICMR workflow search", 1, """
        MATCH (d:ClinicalDocument)-[:HAS_WORKFLOW_PAGE]->(p:WorkflowPage)
        WHERE (' ' + p.terms + ' ') CONTAINS (' ' + $key + ' ') RETURN DISTINCT d.title
    """, (("ICMR", "SELECT DISTINCT title FROM page WHERE word IN ({})"),), (
        ("dermoscopy", "Scabies", "Which indexed ICMR workflow contains the word ‘dermoscopy’?"),
        ("amblyopia", "Cataract", "Where does the ICMR workflow index mention ‘amblyopia’?"),
        ("rhabdomyolysis", "Acute Kidney Injury(AKI)", "Which ICMR workflow turns up for the search term ‘rhabdomyolysis’?"),
        ("phimosis", "Acute Urinary Retention", "Which of these ICMR documents includes ‘phimosis’ on an indexed page?"),
    )),
    Family("CDC guideline navigation", 1, """
        MATCH (:ClinicalDocument)-[:HAS_REGIMEN_CARD]->(c:GuidelineCard) WHERE c.heading CONTAINS $key RETURN DISTINCT c.title
    """, (("CDC", "SELECT DISTINCT title FROM card WHERE instr(heading, ?) > 0"),), (
        ("Chlamydial Pneumonia Among Infants", "Chlamydial Infections", "Which CDC chapter contains the card on chlamydial pneumonia among infants?"),
        ("Pediculosis Pubis", "Ectoparasitic Infections", "Where does the CDC STI snapshot file the card for pediculosis pubis?"),
        ("Urethral Meatus Warts", "Anogenital Warts", "Which CDC page includes a separate heading for urethral meatus warts?"),
        ("Gonococcal Ophthalmia Neonatorum", "Gonococcal Infections Among Neonates", "Where is the CDC card on gonococcal ophthalmia neonatorum indexed?"),
    )),
]
