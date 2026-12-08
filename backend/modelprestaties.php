<?php

const EVALUATION_FIELDS = [
    'test_sessie', 'testbestand', 'test_tijdstip', 'vogel_aanwezig', 'vogel_gedetecteerd',
    'betrouwbaarheidsscore', 'model_versie', 'confidence_threshold', 'is_simulatie', 'opmerking'
];

function evaluationAdminAllowed(): bool
{
    $user = $_SERVER['REMOTE_USER'] ?? '';
    $allowed = array_map('trim', explode(',', getenv('FLOCKSHIELD_EVALUATION_ADMINS') ?: ''));
    return $user !== '' && in_array($user, $allowed, true);
}

function requireEvaluationAccess(string $method, string $path): void
{
    if ($method === 'GET' && in_array($path, ['/filters', '/sessies', '/modellen', '/resultaten'], true)) return;
    if (!evaluationAdminAllowed() || ($method !== 'GET' && ($_SERVER['HTTP_X_FLOCKSHIELD_ADMIN'] ?? '') !== '1')) {
        sendJson(['error'=>'Beheer vereist geauthenticeerde toegang.'], 403);
    }
}

function evaluationBit($value): int
{
    if (in_array($value, [true, 1, '1'], true)) return 1;
    if (in_array($value, [false, 0, '0'], true)) return 0;
    throw new InvalidArgumentException('Kies 0 of 1 voor aanwezigheid, voorspelling en simulatie.');
}

function evaluationScore($value): string
{
    if ((!is_string($value) && !is_int($value) && !is_float($value)) ||
        !preg_match('/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/D', (string) $value)) {
        throw new InvalidArgumentException('Scores en drempels moeten tussen 0 en 1 liggen, met maximaal vier decimalen.');
    }
    return number_format((float) $value, 4, '.', '');
}

function evaluationText($value, int $max, string $field, bool $optional = false): ?string
{
    if ($optional && ($value === null || $value === '')) return null;
    if (!is_string($value)) throw new InvalidArgumentException("Vul $field in.");
    $value = trim($value);
    if ($value === '' || !preg_match('//u', $value) || preg_match_all('/./us', $value) + preg_match_all('/[\x{10000}-\x{10FFFF}]/u', $value) > $max) {
        throw new InvalidArgumentException("$field is leeg of langer dan $max tekens.");
    }
    return $value;
}

function evaluationRow(array $input): array
{
    $time = $input['test_tijdstip'] ?? null;
    if (!is_string($time) || !preg_match('/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/D', $time)) {
        throw new InvalidArgumentException('Gebruik een geldige testdatum met tijdzone.');
    }
    try {
        $date = new DateTimeImmutable($time);
        $problems = DateTimeImmutable::getLastErrors();
        if ($problems !== false && ($problems['warning_count'] || $problems['error_count'])) throw new Exception();
    } catch (Exception $e) {
        throw new InvalidArgumentException('Ongeldige testdatum.');
    }
    $score = $input['betrouwbaarheidsscore'] ?? null;
    return [
        'test_sessie' => evaluationText($input['test_sessie'] ?? null, 100, 'Testsessie'),
        'testbestand' => evaluationText($input['testbestand'] ?? null, 255, 'Testbestand'),
        'test_tijdstip' => $date->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s.v'),
        'vogel_aanwezig' => evaluationBit($input['vogel_aanwezig'] ?? null),
        'vogel_gedetecteerd' => evaluationBit($input['vogel_gedetecteerd'] ?? null),
        'betrouwbaarheidsscore' => $score === null || $score === '' ? null : evaluationScore($score),
        'model_versie' => evaluationText($input['model_versie'] ?? null, 100, 'Modelversie'),
        'confidence_threshold' => evaluationScore($input['confidence_threshold'] ?? null),
        'is_simulatie' => evaluationBit($input['is_simulatie'] ?? null),
        'opmerking' => evaluationText($input['opmerking'] ?? null, 500, 'Opmerking', true),
    ];
}

function evaluationMetrics(array $counts): array
{
    $tp = (int) ($counts['tp'] ?? 0);
    $fp = (int) ($counts['fp'] ?? 0);
    $fn = (int) ($counts['fn'] ?? 0);
    $tn = (int) ($counts['tn'] ?? 0);
    $total = $tp + $fp + $fn + $tn;
    $ratio = fn($a, $b) => $b ? 100 * $a / $b : null;
    return [
        'tp'=>$tp, 'fp'=>$fp, 'fn'=>$fn, 'tn'=>$tn, 'total'=>$total,
        'precision'=>$ratio($tp,$tp+$fp), 'recall'=>$ratio($tp,$tp+$fn),
        'accuracy'=>$ratio($tp+$tn,$total), 'f1'=>$ratio(2*$tp,2*$tp+$fp+$fn),
        'last'=>$counts['last'] ?? null,
    ];
}

function evaluationQuery(PDO $db, string $sql, array $params = []): PDOStatement
{
    $statement = $db->prepare($sql);
    $statement->execute($params);
    return $statement;
}

function saveEvaluation(PDO $db, array $row, ?string $id = null): void
{
    if ($id === null) {
        $columns = implode(', ', EVALUATION_FIELDS);
        $values = implode(', ', array_map(fn($field) => ':' . $field, EVALUATION_FIELDS));
        evaluationQuery($db, "INSERT INTO dbo.DetectieEvaluaties (evaluatie_id, module_id, $columns) VALUES (NEWID(), 1, $values)", $row);
        return;
    }
    $set = implode(', ', array_map(fn($field) => "$field = :$field", EVALUATION_FIELDS));
    if (!evaluationQuery($db, "UPDATE dbo.DetectieEvaluaties SET $set WHERE module_id = 1 AND evaluatie_id = :id", $row + ['id'=>$id])->rowCount()) {
        sendJson(['error'=>'Evaluatie niet gevonden.'], 404);
    }
}

function evaluationImport(PDO $db, array $input): array
{
    $rows = $input['rows'] ?? null;
    if (!is_array($rows) || !array_is_list($rows) || count($rows) < 1 || count($rows) > 250) {
        throw new InvalidArgumentException('Importeer 1 tot 250 evaluaties per bestand.');
    }
    $clean = [];
    $errors = [];
    $seen = [];
    foreach ($rows as $index => $row) {
        try {
            if (!is_array($row)) throw new InvalidArgumentException('Ongeldige rij.');
            $valid = evaluationRow($row);
            $key = array_intersect_key($valid, array_flip(['test_sessie', 'testbestand', 'model_versie', 'confidence_threshold', 'is_simulatie']));
            $signature = strtolower(json_encode($key, JSON_UNESCAPED_UNICODE));
            if (isset($seen[$signature]) || evaluationQuery($db,
                'SELECT 1 FROM dbo.DetectieEvaluaties WHERE test_sessie=:test_sessie AND testbestand=:testbestand AND model_versie=:model_versie AND confidence_threshold=:confidence_threshold AND is_simulatie=:is_simulatie',
                $key
            )->fetchColumn()) throw new InvalidArgumentException('Dubbele evaluatie.');
            $seen[$signature] = true;
            $clean[] = $valid;
        } catch (InvalidArgumentException $e) {
            $errors[] = ['row'=>$index + 2, 'message'=>$e->getMessage()];
        }
    }
    return [$clean, $errors];
}

function handleEvaluations(PDO $db, string $method, string $uri): void
{
    $path = substr($uri, strlen('/api/modelprestaties'));
    requireEvaluationAccess($method, $path);
    try {
        if ($method === 'GET' && in_array($path, ['/filters', '/sessies', '/modellen'], true)) {
            $groups = evaluationQuery($db, 'SELECT test_sessie, model_versie, confidence_threshold, is_simulatie, MAX(test_tijdstip) AS last
                FROM dbo.DetectieEvaluaties WHERE module_id=1
                GROUP BY test_sessie, model_versie, confidence_threshold, is_simulatie ORDER BY last DESC, test_sessie, model_versie, confidence_threshold')->fetchAll(PDO::FETCH_ASSOC);
            if ($path === '/sessies') sendJson(['sessies'=>array_values(array_unique(array_column($groups, 'test_sessie')))]);
            if ($path === '/modellen') sendJson(['modellen'=>array_values(array_unique(array_column($groups, 'model_versie')))]);
            sendJson(['groepen'=>$groups]);
        }
        if ($method === 'GET' && $path === '/resultaten') {
            $params = [
                'sessie'=>evaluationText($_GET['test_sessie'] ?? null, 100, 'Testsessie'),
                'model'=>evaluationText($_GET['model_versie'] ?? null, 100, 'Modelversie'),
                'drempel'=>evaluationScore($_GET['confidence_threshold'] ?? null),
                'sim'=>evaluationBit($_GET['is_simulatie'] ?? '0'),
            ];
            $counts = evaluationQuery($db, 'SELECT
                SUM(CASE WHEN vogel_aanwezig=1 AND vogel_gedetecteerd=1 THEN 1 ELSE 0 END) AS tp,
                SUM(CASE WHEN vogel_aanwezig=0 AND vogel_gedetecteerd=1 THEN 1 ELSE 0 END) AS fp,
                SUM(CASE WHEN vogel_aanwezig=1 AND vogel_gedetecteerd=0 THEN 1 ELSE 0 END) AS fn,
                SUM(CASE WHEN vogel_aanwezig=0 AND vogel_gedetecteerd=0 THEN 1 ELSE 0 END) AS tn,
                MAX(test_tijdstip) AS last FROM dbo.DetectieEvaluaties
                WHERE module_id=1 AND test_sessie=:sessie AND model_versie=:model AND confidence_threshold=:drempel AND is_simulatie=:sim', $params)->fetch(PDO::FETCH_ASSOC);
            sendJson(evaluationMetrics($counts));
        }
        if ($path === '/evaluaties' && $method === 'GET') {
            $where = 'WHERE module_id=1';
            $params = [];
            $search = evaluationText($_GET['q'] ?? null, 255, 'Zoekterm', true);
            if ($search !== null) {
                $where .= ' AND (CHARINDEX(:q1, testbestand)>0 OR CHARINDEX(:q2, test_sessie)>0 OR CHARINDEX(:q3, model_versie)>0)';
                $params += ['q1'=>$search, 'q2'=>$search, 'q3'=>$search];
            }
            if (isset($_GET['sim']) && $_GET['sim'] !== '') {
                $where .= ' AND is_simulatie=:sim';
                $params['sim'] = evaluationBit($_GET['sim']);
            }
            $sortKey = $_GET['sort'] ?? '';
            $sort = is_string($sortKey) ? (['old'=>'test_tijdstip ASC','file'=>'testbestand ASC','session'=>'test_sessie ASC'][$sortKey] ?? 'test_tijdstip DESC') : 'test_tijdstip DESC';
            $page = max(1, min(100000, (int)($_GET['page'] ?? 1)));
            $offset = ($page-1)*25;
            $total = evaluationQuery($db, "SELECT COUNT(*) FROM dbo.DetectieEvaluaties $where", $params)->fetchColumn();
            $rows = evaluationQuery($db, "SELECT * FROM dbo.DetectieEvaluaties $where ORDER BY $sort, evaluatie_id OFFSET $offset ROWS FETCH NEXT 25 ROWS ONLY", $params)->fetchAll(PDO::FETCH_ASSOC);
            $summary = evaluationQuery($db, 'SELECT
                COUNT(CASE WHEN is_simulatie=0 THEN 1 END) AS echt, COUNT(CASE WHEN is_simulatie=1 THEN 1 END) AS simulatie,
                COUNT(DISTINCT test_sessie) AS sessies, COUNT(DISTINCT model_versie) AS modellen, MAX(test_tijdstip) AS last
                FROM dbo.DetectieEvaluaties WHERE module_id=1')->fetch(PDO::FETCH_ASSOC);
            sendJson(['rows'=>$rows,'total'=>(int)$total,'summary'=>$summary]);
        }
        if ($path === '/evaluaties' && $method === 'POST') {
            saveEvaluation($db, evaluationRow(getRequestData()));
            sendJson(['message'=>'Evaluatie toegevoegd.'], 201);
        }
        if (preg_match('#^/evaluaties/([^/]+)$#', $path, $match) && isValidUuid($match[1])) {
            $id = $match[1];
            if ($method === 'GET') {
                $row = evaluationQuery($db, 'SELECT * FROM dbo.DetectieEvaluaties WHERE module_id=1 AND evaluatie_id=:id', ['id'=>$id])->fetch(PDO::FETCH_ASSOC);
                if (!$row) sendJson(['error'=>'Evaluatie niet gevonden.'], 404);
                sendJson($row);
            }
            if ($method === 'PUT') {
                saveEvaluation($db, evaluationRow(getRequestData()), $id);
                sendJson(['message'=>'Evaluatie aangepast.']);
            }
            if ($method === 'DELETE') {
                $removed = evaluationQuery($db, 'DELETE FROM dbo.DetectieEvaluaties WHERE module_id=1 AND evaluatie_id=:id', ['id'=>$id])->rowCount();
                if (!$removed) sendJson(['error'=>'Evaluatie niet gevonden.'], 404);
                sendJson(['message'=>'Evaluatie verwijderd.']);
            }
        }
        if ($path === '/import' && $method === 'POST') {
            $input = getRequestData();
            [$rows, $errors] = evaluationImport($db, $input);
            if (($input['bevestigen'] ?? false) !== true) sendJson(['rows'=>$rows,'errors'=>$errors]);
            if ($errors) sendJson(['error'=>'Corrigeer eerst alle importfouten.', 'errors'=>$errors], 422);
            $db->beginTransaction();
            foreach ($rows as $row) saveEvaluation($db, $row);
            $db->commit();
            sendJson(['message'=>count($rows).' evaluaties geïmporteerd.'], 201);
        }
        sendJson(['error'=>'Route niet gevonden.'], 404);
    } catch (InvalidArgumentException $e) {
        sendJson(['error'=>$e->getMessage()], 400);
    } catch (PDOException $e) {
        if ($db->inTransaction()) $db->rollBack();
        $duplicate = in_array((int)($e->errorInfo[1] ?? 0), [2601,2627], true);
        sendJson(['error'=>$duplicate ? 'Deze combinatie bestaat al.' : 'Evaluatiegegevens tijdelijk niet beschikbaar.'], $duplicate ? 409 : 503);
    }
}
