# Évaluation du RAG (2026-12-13)

15 questions, 46 extraits indexés, embeddings bge-m3, k = 5.

| Méthode | hit@5 | recall@5 | MRR |
| --- | --- | --- | --- |
| vector | 100 % | 86 % | 0.87 |
| fulltext | 93 % | 72 % | 0.69 |
| hybrid | 93 % | 83 % | 0.82 |

MRR par type de question : paraphrases → vector 0.82 · fulltext 0.55 · hybrid 0.73 ; mots exacts → vector 0.93 · fulltext 0.86 · hybrid 0.93.

## Rang du premier extrait pertinent (✗ = absent des 5 premiers)

| Question | Type | Vecteurs | Plein texte | Hybride |
| --- | --- | --- | --- | --- |
| Est-ce que je peux venir avec mon chien ? | paraphrase | #3 | #3 | #2 |
| Où faire garder un bébé de quelques mois pendant que je skie ? | paraphrase | #1 | #1 | #1 |
| Club pour les enfants de 6 mois à 5 ans | mots exacts | #1 | #1 | #1 |
| Des balades faciles avec un landau | paraphrase | #4 | ✗ | ✗ |
| Station labellisée Famille Plus dans les Alpes-Maritimes | mots exacts | #1 | #1 | #1 |
| Ateliers origami et bracelets brésiliens pour les enfants | mots exacts | #1 | #1 | #1 |
| Ma mère ne skie pas, elle voudrait nager et se détendre | paraphrase | #1 | #5 | #3 |
| Que faire un jour de mauvais temps quand on ne veut pas skier ? | paraphrase | #1 | #3 | #1 |
| Une activité insolite sous la glace d'un lac | paraphrase | #1 | #1 | #1 |
| Je pars avec des potes, on veut sortir boire un verre et danser le soir | paraphrase | #1 | #2 | #1 |
| karaoké | mots exacts | #2 | #2 | #2 |
| concert rock et spectacle d'illusion | mots exacts | #1 | #1 | #1 |
| Faire la fête pour le passage à la nouvelle année | paraphrase | #1 | #1 | #1 |
| Feu d'artifice à minuit puis DJ set le 31 décembre | mots exacts | #1 | #2 | #1 |
| descente aux flambeaux pour le réveillon | mots exacts | #1 | #1 | #1 |
