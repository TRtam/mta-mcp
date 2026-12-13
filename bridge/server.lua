--[[
    MTA bridge for the mta-mcp server.

    One HTTP export, httpCall(payloadJson), performs every action. The payload
    is a JSON object with an "action" field. Every call must carry the API key
    in the "api-key" header; MTA exposes incoming headers as requestHeaders.
]]

local apiKey = get("@apiKey") or ""

--[[
    Client requests are asynchronous: the HTTP call starts one, and the MCP
    polls for the result. MTA runs HTTP exports on the main thread, so a
    coroutine cannot be yielded while waiting for the client.
]]

local pendingClientRequests = {}
local nextClientRequestId = 0
local clientRequestTimeoutMs = 20000
local clientsReady = {}

local function isAuthorised()
    return apiKey ~= ""
        and type(requestHeaders) == "table"
        and requestHeaders["api-key"] == apiKey
end

local function playerKey(player)
    return getPlayerSerial(player)
end

local function describeValue(value)
    if isElement(value) then
        return "element:" .. getElementType(value)
    end

    if type(value) == "table" then
        local encoded = toJSON(value)
        if encoded then
            return encoded
        end
    end

    return tostring(value)
end

-- Runs the code as a function body. Code that is a single expression is also
-- accepted, because the first attempt compiles "return " .. code.
local function runCode(code)
    local compileOk, chunk, compileError = pcall(loadstring, "return " .. code)
    local isExpression = compileOk and chunk ~= nil

    if not isExpression then
        compileOk, chunk, compileError = pcall(loadstring, code)
    end

    if not compileOk or not chunk then
        return { ok = false, error = tostring(compileError) }
    end

    local results = { pcall(chunk) }
    if not results[1] then
        return { ok = false, error = tostring(results[2]) }
    end

    local values = {}
    for index = 2, #results do
        values[#values + 1] = {
            value = describeValue(results[index]),
            type = type(results[index]),
        }
    end

    return { ok = true, results = values }
end

local function findPlayer(name)
    if not name or name == "" then
        return getElementsByType("player")[1]
    end

    local player = getPlayerFromName(name)
    if isElement(player) then
        return player
    end

    local lowerName = string.lower(name)
    for _, candidate in ipairs(getElementsByType("player")) do
        local candidateName = string.lower(getPlayerName(candidate))
        if string.find(candidateName, lowerName, 1, true) then
            return candidate
        end
    end

    return nil
end

local function startClientRequest(player, code)
    if not isElement(player) then
        return { ok = false, error = "player not found" }
    end

    nextClientRequestId = nextClientRequestId + 1
    local requestId = tostring(nextClientRequestId)

    pendingClientRequests[requestId] = {
        player = player,
        response = nil,
        startedAt = getTickCount(),
    }

    if code then
        triggerClientEvent(player, "mtamcpbridge:run", resourceRoot, requestId, code)
    else
        triggerClientEvent(player, "mtamcpbridge:ping", resourceRoot, requestId)
    end

    return {
        ok = true,
        pending = true,
        requestId = requestId,
    }
end

local function getClientResult(requestId)
    local pending = pendingClientRequests[tostring(requestId)]
    if not pending then
        return { ok = false, error = "unknown client request: " .. tostring(requestId) }
    end

    if pending.response then
        pendingClientRequests[tostring(requestId)] = nil
        return pending.response
    end

    if getTickCount() - pending.startedAt > clientRequestTimeoutMs then
        pendingClientRequests[tostring(requestId)] = nil
        return { ok = false, error = "client timeout" }
    end

    return { ok = true, pending = true }
end

local function handleResourceAction(action, name)
    local resource = getResourceFromName(name or "")
    if not resource then
        return { ok = false, error = "resource not found: " .. tostring(name) }
    end

    if resource == getThisResource() and action ~= "start" then
        return { ok = false, error = "refusing to stop or restart the bridge resource" }
    end

    if action == "start" then
        return { ok = true, started = startResource(resource) == true }
    end

    if action == "stop" then
        return { ok = true, stopped = stopResource(resource) == true }
    end

    if action == "restart" then
        return { ok = true, restarted = restartResource(resource) == true }
    end

    return { ok = false, error = "unknown resource action" }
end

local function handle(payload)
    local action = payload.action

    if action == "ping" then
        return {
            ok = true,
            result = "pong",
            version = getVersion(),
            players = #getElementsByType("player"),
            resources = #getResources(),
        }
    end

    if action == "runServer" then
        return runCode(payload.code or "")
    end

    if action == "runClient" then
        local player = findPlayer(payload.player)
        if not player then
            return { ok = false, error = "player not found: " .. tostring(payload.player) }
        end

        return startClientRequest(player, payload.code or "")
    end

    if action == "clientResult" then
        return getClientResult(payload.requestId)
    end

    if action == "pingClient" then
        local player = findPlayer(payload.player)
        if not player then
            return { ok = false, error = "player not found: " .. tostring(payload.player) }
        end

        return startClientRequest(player, nil)
    end

    if action == "clientStatus" then
        local player = findPlayer(payload.player)
        if not player then
            return { ok = false, error = "player not found: " .. tostring(payload.player) }
        end

        return {
            ok = true,
            ready = clientsReady[playerKey(player)] == true,
        }
    end

    if action == "executeCommand" then
        local player = findPlayer(payload.player)
        if not player then
            return { ok = false, error = "player not found: " .. tostring(payload.player) }
        end

        local command = payload.command or ""
        local wasHandled = executeCommandHandler(command, player, payload.arguments or "")

        return { ok = true, handled = wasHandled == true }
    end

    if action == "listPlayers" then
        local players = {}
        for _, player in ipairs(getElementsByType("player")) do
            players[#players + 1] = {
                name = getPlayerName(player),
                id = tostring(getElementID(player)),
                serial = getPlayerSerial(player),
            }
        end

        return { ok = true, players = players }
    end

    if action == "startResource" then
        return handleResourceAction("start", payload.name)
    end

    if action == "stopResource" then
        return handleResourceAction("stop", payload.name)
    end

    if action == "restartResource" then
        return handleResourceAction("restart", payload.name)
    end

    return { ok = false, error = "unknown action: " .. tostring(action) }
end

-- The single HTTP export. The JSON payload travels as the only query value.
function httpCall(payloadJson)
    if not isAuthorised() then
        return toJSON({ ok = false, error = "unauthorised" })
    end

    local decoded, payload = pcall(fromJSON, payloadJson or "")
    if not decoded or type(payload) ~= "table" then
        return toJSON({ ok = false, error = "invalid payload" })
    end

    local handled, response = pcall(handle, payload)
    if not handled then
        return toJSON({ ok = false, error = tostring(response) })
    end

    if type(response) == "string" then
        return response
    end

    return toJSON(response)
end

addEvent("mtamcpbridge:run", true)
addEvent("mtamcpbridge:ping", true)
addEvent("mtamcpbridge:result", true)
addEvent("mtamcpbridge:ready", true)

addEventHandler("mtamcpbridge:ready", root, function()
    if not isElement(source) or getElementType(source) ~= "player" then
        return
    end

    clientsReady[playerKey(source)] = true
    outputServerLog("[mtamcpbridge] client ready: " .. getPlayerName(source))
end)

addEventHandler("onPlayerQuit", root, function()
    clientsReady[playerKey(source)] = nil
end)

addEventHandler("mtamcpbridge:result", root, function(requestId, response)
    local pending = pendingClientRequests[tostring(requestId)]
    if not pending or source ~= pending.player then
        return
    end

    pending.response = response
end)
