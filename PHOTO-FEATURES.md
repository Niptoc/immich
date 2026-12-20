# Collage et édition photo

Cette branche publique reprend la base officielle **Immich v3.4.1**
(`22b95194c80a2f2e6201093916b6c8c3d6d271dd`). Elle regroupe le collage,
les transformations et les retouches de lumière et de couleur. Le dépôt d’origine
est [immich-app/immich](https://github.com/immich-app/immich).
## Collage

- Création d’un collage depuis une sélection de 1 à 10 photos.
- Thèmes réutilisables, privés ou publiés, favoris et notation.
- Disposition adaptative des cadres, déplacement, dimensions, rotation et échange de photos.
- Recadrage et zoom dans chaque cadre, avec choix entre remplissage et image entière.
- Formats, marges, espacement, fonds unis, bibliothèque d’images et fonds personnels.
- Textes et stickers avec position, taille, rotation et ordre de superposition.
- Export JPEG ou PNG à partir des originaux, enregistré comme nouvelle photo
  dans la galerie et identifié par le tag `collage`.
- Date et heure de création propres au collage dans les métadonnées du fichier.
- Rendu serveur, contrôle des droits et du quota, opérations reprises sans double import.

## Éditeur photo web

- Redressement libre de −45° à +45° avec curseur et saisie au dixième de degré.
- Rotations par quarts de tour, retournements et proportions de recadrage.
- Remplissage sans coins vides lors du redressement.
- Repères : aucune grille, tiers ou grille fine.
- Comparaison avec l’original en maintenant le bouton dédié.
- Historique avec Ctrl/Cmd+Z et Ctrl/Cmd+Maj+Z, et réinitialisations indépendantes.
- **Sauvegarder** applique les modifications à la photo existante dans Immich.
- **Sauvegarder une copie**, sous le premier bouton, crée une image indépendante :
  `portrait.jpeg` devient `portrait-edited.jpeg`.
- La copie reprend les métadonnées EXIF/IPTC/XMP compatibles, les données descriptives,
  tags et statut favori. Dimensions et orientation sont actualisées. Les identifiants,
  liens de partage et associations d’albums ne sont pas dupliqués.
- Le cadre reste aligné avec l’image après 90°, 180° et 270° ; les flèches du clavier
  suivent les axes visibles et le cadrage est conservé pendant les rotations.

Les métadonnées des photos sources ne sont pas transférées aux collages composés
de plusieurs images. La copie de leurs métadonnées concerne l’enregistrement d’une
photo retouchée avec **Sauvegarder une copie**.

## Lumière, couleurs et filtres

Les onglets **Recadrer et tourner**, **Réglages** et **Filtres** partagent le même
aperçu, le même historique et les deux modes de sauvegarde. Changer d’onglet ne
réinitialise aucun réglage. Les flèches gauche et droite changent d’onglet lorsque
la barre d’onglets a le focus.

- **Lumière** : luminosité (`brightness`), contraste (`contrast`), hautes lumières
  (`highlights`), ombres (`shadows`), point blanc (`whitePoint`) et point noir
  (`blackPoint`).
- **Couleurs** : saturation (`saturation`), température relative (`temperature`)
  et teinte vert–magenta (`tint`).
- **Filtres** : original, noir et blanc, chaud, froid et doux. Les miniatures montrent
  le cadre et les réglages manuels avec chaque filtre à pleine intensité. Le curseur
  dose le filtre sélectionné de 0 à 100 %.

Les neuf réglages vont de −100 à +100, avec 0 comme valeur neutre. Chaque réglage
et chaque groupe peuvent être réinitialisés séparément. L’amélioration automatique
analyse la zone recadrée sans les retouches de couleur. Elle remplace les valeurs de
lumière par une proposition modérée, que l’on peut ensuite ajuster. Elle conserve
la couleur, le filtre et la géométrie ; plusieurs clics ne cumulent pas les effets.

La **Retouche IA** reconnaît la scène (nuit, contre-jour, extérieur de jour, intérieur)
avec le modèle de recherche visuelle configuré, en comparant les scènes entre elles,
et propose des valeurs absolues de lumière et de couleur (balance des blancs partielle,
selon la scène). L’amélioration automatique reste proposée comme **Correction standard**
lorsque la scène est incertaine ou le modèle indisponible.

L’action persistée `adjust` contient `version: 1`, les neuf valeurs, `filter` et
`intensity`. Les filtres sont identifiés par `original`, `monochrome`, `warm`,
`cool` ou `soft`. Le serveur valide les valeurs finies, les bornes et la version.
Les retouches précédentes, sans action `adjust`, restent valides et ne reçoivent
aucune correction de lumière ou de couleur. Aucun changement de schéma de base
de données n’est nécessaire.

**Ordre de rendu.** Le serveur applique l’orientation du fichier et le redressement
fin, puis le recadrage et les rotations ou retournements exacts. Le traitement
partagé en sRGB applique ensuite la lumière, la couleur, puis le filtre. La courbe
de lumière reste croissante ; ses corrections d’ombres et de hautes lumières sont
progressives. Le filtre se mélange au rendu manuel selon son intensité. Dans
l’aperçu, la même transformation par pixel peut précéder le recadrage et les quarts
de tour, qui ne font que sélectionner ou permuter les pixels. Le calcul ne modifie
pas l’alpha. L’aperçu est limité à 1 280 pixels sur le plus grand côté ; l’export
utilise la pleine définition et le profil sRGB. Le rééchantillonnage et la compression
des formats avec perte peuvent entraîner de légers écarts de pixels.

**Compatibilité mobile.** La synchronisation V1 continue d’envoyer seulement les
actions géométriques qu’elle connaît. Les nouveaux réglages restent stockés côté
serveur et appliqués dans les rendus. Les anciens clients ne peuvent pas modifier
ou réinitialiser un jeu de retouches qu’ils ne savent pas représenter. L’éditeur
web annonce `supportsAdjustments` lors de la lecture, de l’enregistrement et de
la réinitialisation, pour permettre ces opérations délibérées.

## Autres intégrations incluses

Le workflow **Redresser automatiquement la photo** et son modèle d’orientation
sont inclus, ainsi que l’adaptation de la synchronisation des retouches fines
pour le client mobile officiel. Les retouches fines sont conservées sur le
serveur et dans l’éditeur web.

## Construire les images

Depuis le dossier des sources intégrées à la v3.4.1 :

```sh
docker build -f server/Dockerfile -t immich-photo:3.4.1 .
```

Cette image regroupe le serveur et l’interface web modifiés. Pour le workflow
d’orientation automatique, construire aussi le service machine learning de cette branche :

```sh
docker build -f machine-learning/Dockerfile -t immich-photo-ml:3.4.1 machine-learning
```

Dans le fichier Compose correspondant à Immich **v3.4.1**, utiliser
`immich-photo:3.4.1` pour `immich-server` et `immich-photo-ml:3.4.1` pour
`immich-machine-learning`. Conserver les volumes et la configuration de l’instance.
Les migrations du collage s’appliquent au démarrage ; sauvegarder ensemble la
base PostgreSQL et le volume média avant une première installation de ces fonctions.
Les dossiers `collage-themes` et `collage-backgrounds` font partie du volume média.

La documentation générale de développement et d’installation reste celle
[d’Immich](https://immich.app/docs/overview/introduction).

## Vérifications et sources

Les tests du collage, de l’éditeur, de l’orientation et de la synchronisation
figurent avec les sources. La dernière correction de recadrage a été vérifiée
avec les **12 tests ciblés** du gestionnaire de transformations, une image
synthétique dans le navigateur et la compilation de production v3.3.6.

Pour le deuxième lot, les **151 tests ciblés** couvrent les réglages, l’historique,
les entrées de l’API, le rendu enregistré, la copie et la synchronisation V1. Les
compilations de production web et serveur et le contrôle Svelte ciblé ont réussi.
La vérification sur une image synthétique couvre aussi les onglets, les filtres,
les raccourcis, l’amélioration automatique répétée et une largeur de 390 px.

Pour reprendre le contrôle de l’éditeur après avoir compilé le SDK :

```sh
cd web
pnpm exec svelte-check --tsconfig ./tsconfig.editor-check.json --fail-on-warnings
pnpm exec vitest run src/lib/utils/photo-adjustments.spec.ts src/lib/managers/edit/transform-manager.svelte.spec.ts
```

Principaux points d’entrée :

- `web/src/lib/features/photo-collage/` : interface du collage.
- `server/src/services/collage.service.ts` : thèmes, ressources et rendu des collages.
- `web/src/lib/components/asset-viewer/editor/` : éditeur photo.
- `web/src/lib/managers/edit/` : géométrie et historique de l’éditeur.
- `server/src/services/photo-editor.service.ts` : création des copies retouchées.
- `server/src/services/photo-orientation.service.ts` : workflow d’orientation.

## Licence

Le projet conserve la licence [GNU AGPL v3](LICENSE) d’Immich. Les mentions et
licences des icônes, des polices et du modèle d’orientation sont conservées avec
leurs fichiers. Les fonds du collage ont été générés pour ce développement ;
leur description se trouve dans `web/static/collage-backgrounds/README.md`.
