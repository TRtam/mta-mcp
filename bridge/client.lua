--[[
    Client side of the mta-mcp bridge. The server sends code to run, and the
    result goes back with triggerServerEvent. The code is a function body; use
    return to send a value back.
]]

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

addEvent("mtamcpbridge:result", true)
addEvent("mtamcpbridge:run", true)
addEvent("mtamcpbridge:ping", true)
addEvent("mtamcpbridge:ready", true)

addEventHandler("mtamcpbridge:run", resourceRoot, function(requestId, code)
    local payload = runCode(code or "")
    triggerServerEvent("mtamcpbridge:result", localPlayer, requestId, toJSON(payload))
end)

addEventHandler("mtamcpbridge:ping", resourceRoot, function(requestId)
    triggerServerEvent("mtamcpbridge:result", localPlayer, requestId, toJSON({
        ok = true,
        results = {
            { value = "pong", type = "string" },
        },
    }))
end)

triggerServerEvent("mtamcpbridge:ready", localPlayer)
