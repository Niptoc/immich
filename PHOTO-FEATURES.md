# Collage et édition photo

Cette branche publique reprend la base officielle **Immich v3.3.6**
(`587f549f46f1cd1822a06e16dcccecef04ea4565`) et les fonctions validées au
9 novembre 2026. Le dépôt d’origine est [immich-app/immich](https://github.com/immich-app/immich).
La branche `main` reste la référence amont copiée lors de la création du fork ;
`photo-collage-editor` est la branche de ce développement.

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

## Autres intégrations incluses

Le workflow **Redresser automatiquement la photo** et son modèle d’orientation
sont inclus, ainsi que l’adaptation de la synchronisation des retouches fines
pour le client mobile officiel. Les retouches fines sont conservées sur le
serveur et dans l’éditeur web.

## Construire les images

Depuis un clone complet de cette branche :

```sh
git clone --branch photo-collage-editor https://github.com/Niptoc/immich.git
cd immich
docker build -f server/Dockerfile -t immich-photo:3.3.6 .
```

Cette image regroupe le serveur et l’interface web modifiés. Pour le workflow
d’orientation automatique, construire aussi le service machine learning de cette branche :

```sh
docker build -f machine-learning/Dockerfile -t immich-photo-ml:3.3.6 machine-learning
```

Dans le fichier Compose correspondant à Immich **v3.3.6**, utiliser
`immich-photo:3.3.6` pour `immich-server` et `immich-photo-ml:3.3.6` pour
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
