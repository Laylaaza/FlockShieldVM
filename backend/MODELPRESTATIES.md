# Modelprestaties

De functies gebruiken de bestaande verbinding met FlockShield en lezen en schrijven uitsluitend in `dbo.DetectieEvaluaties`. Maak de tabel handmatig volgens de projectspecificatie, inclusief de primaire sleutel, foreign key, unieke combinatie en scoreconstraints. Zorg dat module 1 bestaat. De databasegebruiker heeft voor de publieke grafieken SELECT nodig. Geef alleen als beheer is ingericht ook de nodige INSERT-, UPDATE- en DELETE-rechten op deze tabel.

## Routes

Alle routes hieronder beginnen met `/api/modelprestaties/`.

| Methode | Route | Functie |
|---|---|---|
| GET | `toegang` | Geeft aan of de server de gebruiker als beheerder herkent |
| GET | `filters` | Beschikbare combinaties van sessie, model, drempel en simulatietype |
| GET | `sessies`, `modellen` | Beschikbare sessies en modelversies |
| GET | `resultaten` | KPI’s en aantallen voor één combinatie |
| GET | `evaluaties`, `evaluaties/{id}` | Beveiligd overzicht en detail |
| POST | `evaluaties` | Evaluatie toevoegen |
| PUT, DELETE | `evaluaties/{id}` | Evaluatie aanpassen of verwijderen |
| POST | `import` | CSV-rijen valideren en, met `bevestigen: true`, atomair opslaan |

Op Ubuntu moeten de modelroutes via de bestaande PHP-upstream bereikbaar worden gemaakt. Open de vijf publieke leesroutes afzonderlijk of met een expliciete allowlist. Behoud de toegangsregels voor andere API-routes.

## Beheertoegang

Zonder configuratie is beheer gesloten, ook wanneer iemand de route direct aanroept. Configureer server-side authenticatie voor de beheerpagina en beheerroutes. Laat de vertrouwde webserver de geverifieerde gebruikersnaam als FastCGI-variabele `REMOTE_USER` aan PHP doorgeven. Leid die waarde uitsluitend af uit de ingestelde authenticatie. Geef de toegestane gebruikersnamen kommagescheiden door via de PHP-omgeving `FLOCKSHIELD_EVALUATION_ADMINS`. Een reverse proxy mag geen door de bezoeker aangeleverde identiteit doorgeven als geverifieerde gebruiker. Beheeracties vereisen ook `X-FlockShield-Admin: 1` en worden vanuit dezelfde origin verstuurd. De backend zet voor deze API geen cross-origin toegang open.

## CSV

Gebruik het downloadbare template, opsplitsing met komma’s en UTF-8. Datums gebruiken ISO 8601 met tijdzone. Booleans gebruiken 0 of 1, scores een punt als decimaalteken. De voorcontrole wijzigt geen records. De bevestiging valideert opnieuw en gebruikt de unieke databaseconstraint als laatste controle op dubbelen.
