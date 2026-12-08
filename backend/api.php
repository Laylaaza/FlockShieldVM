<?php
/*
 * FlockShield API
 *
 * Start vanuit de map waarin de map "flockshield" staat:
 * php -S localhost:8000 -t flockshield flockshield/api.php
 *
 * Voorbeeld:
 * http://localhost:8000/api/status
 */

// --------------------------------------------------
// 1. INSTELLINGEN
// --------------------------------------------------

// Vul deze gegevens in zodra je toegang hebt tot SQL Server.
$dbHost = getenv("FLOCKSHIELD_DB_HOST") ?: "127.0.0.1,15433";
$dbName = "FlockShield";
$dbUser = "flockshield_api";
$dbPass = getenv("FLOCKSHIELD_DB_PASSWORD");

if (is_readable("/etc/flockshield/db-password")) {
    $dbHost = "10.1.1.88,1433";
    $dbPass = trim(file_get_contents("/etc/flockshield/db-password"));
}
// --------------------------------------------------
// 2. ALGEMENE API-INSTELLINGEN
// --------------------------------------------------

header("Content-Type: application/json; charset=utf-8");

header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: GET, POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type");

if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") {
    http_response_code(204);
    exit;
}

// JSON terugsturen en de request beëindigen.
function sendJson($data, $statusCode = 200)
{
    http_response_code($statusCode);

    echo json_encode(
        $data,
        JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE
    );

    exit;
}

// JSON uit een POST-request lezen.
function getRequestData()
{
    $input = file_get_contents("php://input");
    $data = json_decode($input, true);

    if (!is_array($data)) {
        sendJson([
            "error" => "Ongeldige JSON-invoer"
        ], 400);
    }

    return $data;
}

// Controleren of een waarde een geldige UUID is.
function isValidUuid($value)
{
    return is_string($value) &&
        preg_match(
            '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i',
            $value
        );
}

function utcNowWithMilliseconds()
{
    return (new DateTimeImmutable("now", new DateTimeZone("UTC")))->format("Y-m-d H:i:s.v");
}

// Datum controleren en omzetten naar UTC.
function normalizeDateTime($value)
{
    try {
        $date = new DateTimeImmutable($value);
        $date = $date->setTimezone(new DateTimeZone("UTC"));

        return $date->format("Y-m-d H:i:s.v");
    } catch (Exception $e) {
        sendJson([
            "error" => "Ongeldige datum of tijd"
        ], 400);
    }
}

// --------------------------------------------------
// 3. VERBINDING MET SQL SERVER
// --------------------------------------------------

$evaluationPath = parse_url($_SERVER["REQUEST_URI"], PHP_URL_PATH);
$isEvaluationRequest = is_string($evaluationPath) && str_starts_with($evaluationPath, "/api/modelprestaties/");
if ($isEvaluationRequest) {
    require_once __DIR__ . '/modelprestaties.php';
    header_remove('Access-Control-Allow-Origin');
    header('Cache-Control: no-store');
    if ($_SERVER["REQUEST_METHOD"] === "GET" && $evaluationPath === "/api/modelprestaties/toegang") {
        sendJson(['beheer' => evaluationAdminAllowed()]);
    }
    requireEvaluationAccess($_SERVER["REQUEST_METHOD"], substr($evaluationPath, strlen('/api/modelprestaties')));
}

try {
    $db = new PDO(
        "sqlsrv:Server=$dbHost;Database=$dbName;Encrypt=true;TrustServerCertificate=true",
        $dbUser,
        $dbPass
    );

    $db->setAttribute(
        PDO::ATTR_ERRMODE,
        PDO::ERRMODE_EXCEPTION
    );

} catch (PDOException $e) {
    if ($isEvaluationRequest) {
        sendJson(['error' => 'De evaluatiedatabase is tijdelijk niet bereikbaar.'], 503);
    }
    sendJson([
        "error" => "Databaseverbinding mislukt",
        "message" => "Controleer de SQL Server-instellingen."
    ], 500);
}

// --------------------------------------------------
// 4. REQUEST EN URL BEPALEN
// --------------------------------------------------

$method = $_SERVER["REQUEST_METHOD"];
$uri = parse_url($_SERVER["REQUEST_URI"], PHP_URL_PATH);

if ($isEvaluationRequest) {
    handleEvaluations($db, $method, $uri);
}

// --------------------------------------------------
// 5. API STATUS
// GET /api/status
// --------------------------------------------------

if ($method === "GET" && $uri === "/api/status") {

    $db->query("SELECT 1");

    sendJson([
        "status" => "online",
        "project" => "FlockShield",
        "message" => "API werkt",
        "database" => "connected"
    ]);
}

// --------------------------------------------------
// 6. MODULES OPHALEN
// GET /api/modules
// --------------------------------------------------

elseif ($method === "GET" && $uri === "/api/modules") {

    $statement = $db->query("
        SELECT
            module_id,
            module_code,
            naam,
            module_type,
            status
        FROM Modules
        ORDER BY module_id
    ");

    $modules = $statement->fetchAll(PDO::FETCH_ASSOC);

    sendJson([
        "count" => count($modules),
        "modules" => $modules
    ]);
}

// --------------------------------------------------
// 7. DETECTIES OPHALEN
// GET /api/detections
// --------------------------------------------------

elseif ($method === "GET" && $uri === "/api/detections") {

    // Filter optioneel op module_id voor de live-modulepagina.
    $limit = isset($_GET["limit"])
        ? (int) $_GET["limit"]
        : 200;
    $limit = max(1, min($limit, 1000));

    $moduleId = null;
    if (isset($_GET["module_id"])) {
        $moduleId = filter_var($_GET["module_id"], FILTER_VALIDATE_INT, [
            "options" => ["min_range" => 1]
        ]);
        if ($moduleId === false) {
            sendJson(["error" => "Ongeldig module_id"], 400);
        }
    }

    // JOIN koppelt iedere detectie aan de bijbehorende module.
    $where = $moduleId === null ? "" : "WHERE d.module_id = :module_id";
    $statement = $db->prepare("
        SELECT TOP ($limit)
            d.detectie_id,
            d.module_id,
            m.naam AS module_naam,
            m.module_code,
            d.detectie_tijdstip,
            d.ontvangen_op,
            d.betrouwbaarheidsscore,
            d.invoerbron,
            d.model_versie
        FROM dbo.Detecties d
        LEFT JOIN dbo.Modules m
            ON d.module_id = m.module_id
        $where
        ORDER BY d.detectie_tijdstip DESC, d.ontvangen_op DESC, d.detectie_id DESC
    ");
    $statement->execute(
        $moduleId === null ? [] : [":module_id" => $moduleId]
    );
    $detections = $statement->fetchAll(PDO::FETCH_ASSOC);

    sendJson([
        "count" => count($detections),
        "detections" => $detections
    ]);
}

// --------------------------------------------------
// 8. NIEUWE DETECTIE ONTVANGEN
// POST /api/detections
// --------------------------------------------------


elseif ($method === "POST" && $uri === "/api/detections") {

    $data = getRequestData();

    $required = [
        "detectie_tijdstip",
        "invoerbron",
        "betrouwbaarheidsscore"
    ];

    foreach ($required as $field) {
        if (!isset($data[$field])) {
            sendJson([
                "error" => "Verplicht veld ontbreekt",
                "field" => $field
            ], 400);
        }
    }

    $moduleId = 1;
    $score = $data["betrouwbaarheidsscore"];

    if (!is_numeric($score) || $score < 0 || $score > 1) {
        sendJson([
            "error" => "Betrouwbaarheidsscore moet tussen 0 en 1 liggen"
        ], 400);
    }

    $score = (float) $score;
    if ($score > 0.0 && $score < 0.500) {
        sendJson([
            "message" => "Betrouwbaarheidsscore lager dan 0.500. Detectie niet opgeslagen.",
            "betrouwbaarheidsscore" => $score,
            "opgeslagen" => false,
            "afschrikactie" => false
        ]);
    }

    $detectieTijdstip = normalizeDateTime(
        $data["detectie_tijdstip"]
    );

    $ontvangenOp = isset($data["ontvangen_op"])
        ? normalizeDateTime($data["ontvangen_op"])
        : utcNowWithMilliseconds();

    $storageStep = "transaction";
    try {
        $db->beginTransaction();
        $storageStep = "latest action";

        // Laatste afschrikactie van deze module ophalen.
        $latestStatement = $db->prepare("
            SELECT TOP 1
                detectie_id,
                mechanisme_type,
                status
            FROM Afschrikacties WITH (UPDLOCK, HOLDLOCK)
            WHERE module_id = :module_id
            ORDER BY opdracht_tijdstip DESC, afschrikactie_id DESC
        ");

        $latestStatement->execute([
            ":module_id" => $moduleId
        ]);

        $latestAction = $latestStatement->fetch(PDO::FETCH_ASSOC);

        // --------------------------------------------
        // SCORE 0.000: VOGEL IS VERDWENEN
        // --------------------------------------------

        if ($score == 0.0) {

            // Als er nog geen eerdere detectie/actie is,
            // hoeft er niets gestopt te worden.
            if (!$latestAction) {
                $db->commit();

                sendJson([
                    "message" => "Geen actieve afschrikactie gevonden",
                    "opgeslagen" => false,
                    "afschrikactie" => false
                ]);
            }

            // Als het systeem al uit staat, geen tweede Off maken.
            if (strcasecmp(
                    $latestAction["mechanisme_type"],
                    "Off"
                ) === 0) {

                $db->commit();

                sendJson([
                    "message" => "Systeem was al uitgeschakeld",
                    "opgeslagen" => false,
                    "afschrikactie" => false
                ]);
            }

            // Oude startopdrachten die nog Pending zijn,
            // mogen niet meer uitgevoerd worden.
            $storageStep = "cancel pending start";
            $cancelStatement = $db->prepare("
                UPDATE Afschrikacties
                SET status = 'failed'
                WHERE module_id = :module_id
                  AND status = 'Pending'
                  AND mechanisme_type <> 'Off'
            ");

            $cancelStatement->execute([
                ":module_id" => $moduleId
            ]);

            // Een stopopdracht aanmaken.
            // Deze verwijst naar de laatst opgeslagen detectie.
            $actionId = $db->query("SELECT NEWID()")->fetchColumn();

            $storageStep = "stop action";
            $stopStatement = $db->prepare("
                INSERT INTO Afschrikacties (
                    afschrikactie_id,
                    module_id,
                    detectie_id,
                    mechanisme_type,
                    opdracht_tijdstip,
                    status
                )
                VALUES (
                    :action_id,
                    :module_id,
                    :detectie_id,
                    'Off',
                    :command_time,
                    'Pending'
                )
            ");

            $stopStatement->execute([
                ":action_id" => $actionId,
                ":module_id" => $moduleId,
                ":detectie_id" => $latestAction["detectie_id"],
                ":command_time" => utcNowWithMilliseconds()
            ]);

            $db->commit();

            sendJson([
                "message" => "Vogel verdwenen. Stopopdracht aangemaakt.",
                "betrouwbaarheidsscore" => $score,
                "opgeslagen" => false,
                "mechanisme" => "Off",
                "afschrikactie_id" => $actionId,
                "status" => "Pending"
            ], 201);
        }

        // --------------------------------------------
        // SCORE VANAF 0.500: VOGEL GEDETECTEERD
        // --------------------------------------------

        // Als er al een afschriksysteem actief hoort te zijn,
        // maken we geen nieuwe detectie of startopdracht.
        if (
            $latestAction &&
            strcasecmp($latestAction["mechanisme_type"], "Off") !== 0 &&
            !in_array(strtolower(trim($latestAction["status"])), ["failed", "mislukt"], true)
        ) {
            $db->commit();

            sendJson([
                "message" => "Er is al een afschriksysteem actief",
                "opgeslagen" => false,
                "afschrikactie" => false,
                "actief_mechanisme" => $latestAction["mechanisme_type"]
            ]);
        }

        // Detectie-ID controleren of genereren.
        $detectieId = $data["detectie_id"] ?? null;

        if ($detectieId !== null && !isValidUuid($detectieId)) {
            $db->rollBack();
            sendJson([
                "error" => "Ongeldige detectie_id"
            ], 400);
        }

        if ($detectieId === null) {
            $detectieId = $db->query("SELECT NEWID()")->fetchColumn();
        }

        // Willekeurig één systeem kiezen.
        $mechanisms = ["Strobe", "Spin", "Sound"];
        $selectedMechanism = $mechanisms[array_rand($mechanisms)];

        $actionId = $db->query("SELECT NEWID()")->fetchColumn();

        // Detectie opslaan.
        $storageStep = "detection";
        $detectionStatement = $db->prepare("
            INSERT INTO Detecties (
                detectie_id,
                module_id,
                detectie_tijdstip,
                ontvangen_op,
                betrouwbaarheidsscore,
                invoerbron,
                model_versie
            )
            VALUES (
                :detectie_id,
                :module_id,
                :detectie_tijdstip,
                :ontvangen_op,
                :score,
                :invoerbron,
                :model_versie
            )
        ");

        $detectionStatement->execute([
            ":detectie_id" => $detectieId,
            ":module_id" => $moduleId,
            ":detectie_tijdstip" => $detectieTijdstip,
            ":ontvangen_op" => $ontvangenOp,
            ":score" => $score,
            ":invoerbron" => $data["invoerbron"],
            ":model_versie" => $data["model_versie"] ?? null
        ]);

        // Startopdracht opslaan.
        $storageStep = "start action";
        $actionStatement = $db->prepare("
            INSERT INTO Afschrikacties (
                afschrikactie_id,
                module_id,
                detectie_id,
                mechanisme_type,
                opdracht_tijdstip,
                status
            )
            VALUES (
                :action_id,
                :module_id,
                :detectie_id,
                :mechanisme_type,
                :command_time,
                'Pending'
            )
        ");

        $actionStatement->execute([
            ":action_id" => $actionId,
            ":module_id" => $moduleId,
            ":detectie_id" => $detectieId,
            ":mechanisme_type" => $selectedMechanism,
            ":command_time" => utcNowWithMilliseconds()
        ]);

        $db->commit();

        sendJson([
            "message" => "Detectie en afschrikopdracht opgeslagen",
            "detectie_id" => $detectieId,
            "betrouwbaarheidsscore" => $score,
            "afschrikactie_id" => $actionId,
            "gekozen_mechanisme" => $selectedMechanism,
            "status" => "Pending",
            "opgeslagen" => true
        ], 201);

    } catch (PDOException $e) {

        error_log(sprintf(
            "FlockShield POST /api/detections failed at %s (SQLSTATE %s, driver code %s)",
            $storageStep,
            $e->errorInfo[0] ?? $e->getCode(),
            $e->errorInfo[1] ?? "-"
        ));

        if ($db->inTransaction()) {
            $db->rollBack();
        }

        sendJson([
            "error" => "Verwerken van detectie of stopopdracht mislukt"
        ], 500);
    }
}



// --------------------------------------------------
// 9A. AFSCHRIKACTIES LEZEN VOOR HET DASHBOARD
// GET /api/actions/history
//
// Deze route leest alleen geregistreerde acties.
// De status van Pending opdrachten verandert hierdoor NIET.
// --------------------------------------------------
elseif ($method === "GET" && $uri === "/api/actions/history") {

    $limit = isset($_GET["limit"]) ? (int) $_GET["limit"] : 100;
    $limit = max(1, min($limit, 1000));

    $moduleId = null;
    if (isset($_GET["module_id"])) {
        $moduleId = filter_var($_GET["module_id"], FILTER_VALIDATE_INT, [
            "options" => ["min_range" => 1]
        ]);
        if ($moduleId === false) {
            sendJson(["error" => "Ongeldig module_id"], 400);
        }
    }

    $moduleFilter = $moduleId === null ? "" : "AND a.module_id = :module_id";
    $statement = $db->prepare("
        SELECT TOP ($limit)
            a.afschrikactie_id,
            a.module_id,
            a.detectie_id,
            a.mechanisme_type,
            a.opdracht_tijdstip,
            a.activering_bevestigd_op,
            a.status,
            a.foutmelding,
            d.betrouwbaarheidsscore
        FROM dbo.Afschrikacties AS a
        LEFT JOIN dbo.Detecties AS d
            ON a.detectie_id = d.detectie_id
        WHERE a.mechanisme_type <> 'Off'
        $moduleFilter
        ORDER BY a.opdracht_tijdstip DESC, a.afschrikactie_id DESC
    ");
    $statement->execute(
        $moduleId === null ? [] : [":module_id" => $moduleId]
    );
    $actions = $statement->fetchAll(PDO::FETCH_ASSOC);
    sendJson(["count" => count($actions), "actions" => $actions]);
}

// --------------------------------------------------
// 9. AFSCHRIKACTIES OPHALEN
// GET /api/actions
// --------------------------------------------------


elseif ($method === "GET" && $uri === "/api/actions") {

    // De module-ID uit de URL ophalen.
    $moduleId = $_GET["module_id"] ?? null;

    if (!is_numeric($moduleId) || (int) $moduleId < 1) {
        sendJson([
            "error" => "Een geldige module_id is verplicht"
        ], 400);
    }

    $moduleId = (int) $moduleId;

    // Controleren hoeveel opdrachten maximaal opgehaald mogen worden.
    $limit = isset($_GET["limit"])
        ? (int) $_GET["limit"]
        : 1;

    $limit = max(1, min($limit, 10));

    try {
        // Een transactie voorkomt dat twee verzoeken dezelfde
        // opdracht tegelijkertijd ophalen.
        $db->beginTransaction();

        // Alleen opdrachten ophalen die nog niet zijn opgepakt.
        $statement = $db->prepare("
            SELECT TOP ($limit)
                afschrikactie_id,
                module_id,
                detectie_id,
                mechanisme_type,
                opdracht_tijdstip,
                activering_bevestigd_op,
                status,
                foutmelding
            FROM Afschrikacties WITH (UPDLOCK, READPAST, ROWLOCK)
            WHERE module_id = :module_id
              AND status = 'Pending'
            ORDER BY opdracht_tijdstip ASC
        ");

        $statement->execute([
            ":module_id" => $moduleId
        ]);

        $actions = $statement->fetchAll(PDO::FETCH_ASSOC);

        // De opgehaalde opdrachten op In uitvoering zetten.
        if (count($actions) > 0) {

            $updateStatement = $db->prepare("
                UPDATE Afschrikacties
                SET status = 'In uitvoering'
                WHERE afschrikactie_id = :action_id
            ");

            foreach ($actions as &$action) {

                $updateStatement->execute([
                    ":action_id" => $action["afschrikactie_id"]
                ]);

                $action["status"] = "In uitvoering";
            }

            unset($action);
        }

        $db->commit();

        sendJson([
            "count" => count($actions),
            "actions" => $actions
        ]);

    } catch (PDOException $e) {

        if ($db->inTransaction()) {
            $db->rollBack();
        }

        sendJson([
            "error" => "Afschrikacties ophalen mislukt"
        ], 500);
    }
}


// --------------------------------------------------
// 10. NIEUWE AFSCHRIKACTIE ONTVANGEN
// POST /api/actions
// --------------------------------------------------


elseif ($method === "POST" && $uri === "/api/actions") {

    // De ontvangen JSON uitlezen.
    $data = getRequestData();

    // Verplichte gegevens controleren.
    $required = [
        "afschrikactie_id",
        "module_id",
        "status"
    ];

    foreach ($required as $field) {
        if (!isset($data[$field])) {
            sendJson([
                "error" => "Verplicht veld ontbreekt",
                "field" => $field
            ], 400);
        }
    }

    // Controleren of het actie-ID een geldige UUID is.
    if (!isValidUuid($data["afschrikactie_id"])) {
        sendJson([
            "error" => "Ongeldige afschrikactie_id"
        ], 400);
    }

    // Module-ID controleren.
    if (!is_numeric($data["module_id"]) ||
        (int) $data["module_id"] < 1) {
        sendJson([
            "error" => "Ongeldig module_id"
        ], 400);
    }

    // Alleen deze twee eindstatussen toestaan.
    $allowedStatuses = ["completed", "failed"];

    if (!in_array($data["status"], $allowedStatuses, true)) {
        sendJson([
            "error" => "Status moet completed of failed zijn"
        ], 400);
    }

    // Tijdstip van de bevestiging bepalen.
    $confirmedTime = utcNowWithMilliseconds();

    // Bestaande afschrikactie bijwerken.
    $statement = $db->prepare("
        UPDATE Afschrikacties
        SET
            status = :status,
            activering_bevestigd_op = :confirmed_time,
            foutmelding = :foutmelding
        WHERE afschrikactie_id = :action_id
          AND module_id = :module_id
          AND status = 'In uitvoering'
    ");

    $statement->execute([
        ":status" => $data["status"],
        ":confirmed_time" => $confirmedTime,
        ":foutmelding" => $data["foutmelding"] ?? null,
        ":action_id" => $data["afschrikactie_id"],
        ":module_id" => (int) $data["module_id"]
    ]);

    // Controleren of er daadwerkelijk een bestaande rij is bijgewerkt.
    if ($statement->rowCount() === 0) {
        sendJson([
            "error" => "Afschrikactie niet gevonden of niet in uitvoering"
        ], 404);
    }

    sendJson([
        "message" => "Afschrikactie bijgewerkt",
        "afschrikactie_id" => $data["afschrikactie_id"],
        "status" => $data["status"]
    ]);
}


// --------------------------------------------------
// 11. ENERGIEMETINGEN OPHALEN
// GET /api/energy
// --------------------------------------------------

elseif ($method === "GET" && $uri === "/api/energy") {

    $limit = isset($_GET["limit"])
        ? (int) $_GET["limit"]
        : 100;

    $limit = max(1, min($limit, 1000));

    $statement = $db->query("
        SELECT TOP ($limit)
            energiemeting_id,
            module_id,
            start_tijdstip,
            eind_tijdstip,
            energieverbruik_wh,
            meetmethode,
            activiteit
        FROM Energiemetingen
        ORDER BY start_tijdstip DESC
    ");

    $measurements = $statement->fetchAll(PDO::FETCH_ASSOC);

    sendJson([
        "count" => count($measurements),
        "measurements" => $measurements
    ]);
}

// --------------------------------------------------
// 12. NIEUWE ENERGIEMETING ONTVANGEN
// POST /api/energy
// --------------------------------------------------

elseif ($method === "POST" && $uri === "/api/energy") {

    $data = getRequestData();

    $required = [
        "module_id",
        "start_tijdstip",
        "eind_tijdstip",
        "energieverbruik_wh",
        "meetmethode"
    ];

    foreach ($required as $field) {
        if (!isset($data[$field])) {
            sendJson([
                "error" => "Verplicht veld ontbreekt",
                "field" => $field
            ], 400);
        }
    }

    if (!is_numeric($data["module_id"]) ||
        (int) $data["module_id"] < 1 ||
        !is_numeric($data["energieverbruik_wh"]) ||
        $data["energieverbruik_wh"] < 0) {
        sendJson(["error" => "Ongeldige energiemeting"], 400);
    }

    $statement = $db->prepare("
        INSERT INTO Energiemetingen (
            module_id,
            start_tijdstip,
            eind_tijdstip,
            energieverbruik_wh,
            meetmethode,
            activiteit
        )
        VALUES (
            :module_id,
            :start_time,
            :end_time,
            :energy,
            :method,
            :activity
        )
    ");

    $statement->execute([
        ":module_id" => (int) $data["module_id"],
        ":start_time" => normalizeDateTime($data["start_tijdstip"]),
        ":end_time" => normalizeDateTime($data["eind_tijdstip"]),
        ":energy" => $data["energieverbruik_wh"],
        ":method" => $data["meetmethode"],
        ":activity" => $data["activiteit"] ?? null
    ]);

    sendJson([
        "message" => "Energiemeting opgeslagen"
    ], 201);
}

// --------------------------------------------------
// 13. AI-TESTRONDES OPHALEN
// GET /api/ai/test-rounds
// --------------------------------------------------

elseif ($method === "GET" && $uri === "/api/ai/test-rounds") {

    $statement = $db->query("
        SELECT
            testronde_id,
            naam,
            model_versie,
            gegevensbron,
            beschrijving,
            uitgevoerd_op
        FROM AI_TestRondes
        ORDER BY uitgevoerd_op DESC
    ");

    $rounds = $statement->fetchAll(PDO::FETCH_ASSOC);

    sendJson([
        "count" => count($rounds),
        "test_rounds" => $rounds
    ]);
}

// --------------------------------------------------
// 14. AI-EVALUATIES OPHALEN
// GET /api/ai/evaluations
// --------------------------------------------------

elseif ($method === "GET" && $uri === "/api/ai/evaluations") {

    $statement = $db->query("
        SELECT
            evaluatie_id,
            testronde_id,
            test_item_id,
            testomstandigheid,
            vogels_werkelijk_aanwezig,
            vogels_gedetecteerd,
            betrouwbaarheidsscore
        FROM AI_Evaluaties
        ORDER BY evaluatie_id DESC
    ");

    $evaluations = $statement->fetchAll(PDO::FETCH_ASSOC);

    sendJson([
        "count" => count($evaluations),
        "evaluations" => $evaluations
    ]);
}

// --------------------------------------------------
// 15. NIEUWE AI-EVALUATIE ONTVANGEN
// POST /api/ai/evaluations
// --------------------------------------------------

elseif ($method === "POST" && $uri === "/api/ai/evaluations") {

    $data = getRequestData();

    $required = [
        "testronde_id",
        "test_item_id",
        "vogels_werkelijk_aanwezig",
        "vogels_gedetecteerd"
    ];

    foreach ($required as $field) {
        if (!array_key_exists($field, $data)) {
            sendJson([
                "error" => "Verplicht veld ontbreekt",
                "field" => $field
            ], 400);
        }
    }

    $actual = filter_var(
        $data["vogels_werkelijk_aanwezig"],
        FILTER_VALIDATE_BOOLEAN,
        FILTER_NULL_ON_FAILURE
    );

    $detected = filter_var(
        $data["vogels_gedetecteerd"],
        FILTER_VALIDATE_BOOLEAN,
        FILTER_NULL_ON_FAILURE
    );

    if ($actual === null || $detected === null) {
        sendJson([
            "error" => "Vogelvelden moeten true of false zijn"
        ], 400);
    }

    $score = $data["betrouwbaarheidsscore"] ?? null;

    if ($score !== null &&
        (!is_numeric($score) || $score < 0 || $score > 1)) {
        sendJson([
            "error" => "Betrouwbaarheidsscore moet tussen 0 en 1 liggen"
        ], 400);
    }

    $statement = $db->prepare("
        INSERT INTO AI_Evaluaties (
            testronde_id,
            test_item_id,
            testomstandigheid,
            vogels_werkelijk_aanwezig,
            vogels_gedetecteerd,
            betrouwbaarheidsscore
        )
        VALUES (
            :round_id,
            :item_id,
            :condition,
            :actual,
            :detected,
            :score
        )
    ");

    $statement->execute([
        ":round_id" => (int) $data["testronde_id"],
        ":item_id" => $data["test_item_id"],
        ":condition" => $data["testomstandigheid"] ?? null,
        ":actual" => $actual,
        ":detected" => $detected,
        ":score" => $score
    ]);

    sendJson([
        "message" => "AI-evaluatie opgeslagen"
    ], 201);
}

// --------------------------------------------------
// 16. DASHBOARDGEGEVENS
// GET /api/dashboard
// --------------------------------------------------


elseif ($method === "GET" && $uri === "/api/dashboard") {

    // Bepalen hoeveel dagen de grafiek moet tonen.
    $days = isset($_GET["days"])
        ? (int) $_GET["days"]
        : 7;

    if (!in_array($days, [7, 14], true)) {
        sendJson([
            "error" => "Days moet 7 of 14 zijn"
        ], 400);
    }

    // --------------------------------
    // 1. Aantal geregistreerde modules
    // --------------------------------

    $totalModules = $db->query("
        SELECT COUNT(*)
        FROM Modules
    ")->fetchColumn();

    // --------------------------------
    // 2. Aantal actieve modules
    // --------------------------------

    // Pas deze statuswaarden aan als jouw database
    // andere waarden gebruikt.
    $activeModules = $db->query("
        SELECT COUNT(*)
        FROM Modules
        WHERE LOWER(LTRIM(RTRIM(status)))
              IN ('actief', 'active', 'online')
    ")->fetchColumn();

    // --------------------------------
    // 3. Aantal recente detecties
    // --------------------------------

    // Het dashboard toont maximaal 200 recente detecties.
    $recentDetections = $db->query("
        SELECT COUNT(*)
        FROM (
            SELECT TOP 200 detectie_id
            FROM Detecties
            ORDER BY detectie_tijdstip DESC, ontvangen_op DESC, detectie_id DESC
        ) AS RecentDetections
    ")->fetchColumn();

    // --------------------------------
    // 4. Laatste detectie
    // --------------------------------

    $latestDetection = $db->query("
        SELECT TOP 1
            d.detectie_id,
            d.detectie_tijdstip,
            d.betrouwbaarheidsscore,
            d.invoerbron,
            m.naam AS module_naam
        FROM Detecties d
        LEFT JOIN Modules m
            ON d.module_id = m.module_id
        ORDER BY d.detectie_tijdstip DESC, d.ontvangen_op DESC, d.detectie_id DESC
    ")->fetch(PDO::FETCH_ASSOC);

    // --------------------------------
    // 5. Detecties per dag voor de grafiek
    // --------------------------------

    $today = new DateTimeImmutable(
        "today",
        new DateTimeZone("UTC")
    );

    $startDate = $today->modify("-" . ($days - 1) . " days");

    $statement = $db->prepare("
        SELECT
            CONVERT(varchar(10), CAST(detectie_tijdstip AS date), 23)
                AS detection_date,
            COUNT(*) AS total
        FROM Detecties
        WHERE detectie_tijdstip >= :start_date
          AND detectie_tijdstip < :end_date
        GROUP BY CAST(detectie_tijdstip AS date)
        ORDER BY CAST(detectie_tijdstip AS date)
    ");

    $statement->execute([
        ":start_date" => $startDate->format("Y-m-d 00:00:00"),
        ":end_date" => $today->modify("+1 day")->format("Y-m-d 00:00:00")
    ]);

    $dailyResults = $statement->fetchAll(PDO::FETCH_ASSOC);

    // Eerst alle dagen vullen met 0 detecties.
    $dailyDetections = [];

    for ($i = 0; $i < $days; $i++) {
        $date = $startDate->modify("+$i days")->format("Y-m-d");

        $dailyDetections[$date] = 0;
    }

    // Daarna de echte aantallen invullen.
    foreach ($dailyResults as $result) {
        $dailyDetections[$result["detection_date"]] =
            (int) $result["total"];
    }

    // --------------------------------
    // 6. Modulestatussen
    // --------------------------------

    $moduleStatuses = $db->query("
        SELECT
            status,
            COUNT(*) AS aantal
        FROM Modules
        GROUP BY status
    ")->fetchAll(PDO::FETCH_ASSOC);

    // --------------------------------
    // 7. JSON terugsturen
    // --------------------------------

    sendJson([
        "modules" => [
            "total" => (int) $totalModules,
            "active" => (int) $activeModules,
            "statuses" => $moduleStatuses
        ],
        "detections" => [
            "recent_count" => (int) $recentDetections,
            "latest" => $latestDetection ?: null,
            "daily" => $dailyDetections
        ]
    ]);
}


// --------------------------------------------------
// 17. ONBEKEND ENDPOINT
// --------------------------------------------------

else {
    sendJson([
        "message" => "Endpoint niet gevonden of HTTP-methode niet toegestaan",
        "method" => $method,
        "path" => $uri
    ], 404);
}