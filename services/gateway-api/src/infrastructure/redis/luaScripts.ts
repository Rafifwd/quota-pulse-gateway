export const SLIDING_WINDOW_QUOTA_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local prefix = ARGV[5]

local windowStart = now - window
redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)

local current = redis.call('ZCARD', key)
if (current + cost) > limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetAt = now + window
  if #oldest >= 2 then
    resetAt = tonumber(oldest[2]) + window
  end
  return { 0, math.max(0, limit - current), resetAt, current }
end

for i = 1, cost do
  redis.call('ZADD', key, now, prefix .. ':' .. tostring(i))
end
redis.call('PEXPIRE', key, window)

local newCount = current + cost
local oldestAfter = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local resetAt = now + window
if #oldestAfter >= 2 then
  resetAt = tonumber(oldestAfter[2]) + window
end

return { 1, math.max(0, limit - newCount), resetAt, newCount }
`;

export const INSPECT_SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])

local windowStart = now - window
redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)

local current = redis.call('ZCARD', key)
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local resetAt = now + window
if #oldest >= 2 then
  resetAt = tonumber(oldest[2]) + window
end

return { math.max(0, limit - current), resetAt, current }
`;

export const CIRCUIT_CAN_EXECUTE_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local cooldownMs = tonumber(ARGV[2])

local state = redis.call('HGET', key, 'state') or 'CLOSED'
if state == 'CLOSED' then
  return { 1, 'CLOSED' }
end

if state == 'OPEN' then
  local openedAt = tonumber(redis.call('HGET', key, 'openedAt') or '0')
  if (now - openedAt) >= cooldownMs then
    redis.call('HSET', key, 'state', 'HALF_OPEN', 'openedAt', tostring(now))
    return { 1, 'HALF_OPEN' }
  end
  return { 0, 'OPEN' }
end

-- HALF_OPEN: allow single probe and prevent stampede by flipping back to OPEN until probe finishes
redis.call('HSET', key, 'state', 'OPEN', 'openedAt', tostring(now))
return { 1, 'HALF_OPEN' }
`;

export const CIRCUIT_RECORD_FAILURE_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local threshold = tonumber(ARGV[2])
local cooldownMs = tonumber(ARGV[3])

local prevState = redis.call('HGET', key, 'state') or 'CLOSED'
local failures = tonumber(redis.call('HINCRBY', key, 'failures', 1))

if prevState == 'HALF_OPEN' or failures >= threshold then
  redis.call('HSET', key, 'state', 'OPEN', 'openedAt', tostring(now))
  redis.call('PEXPIRE', key, cooldownMs * 4)
  return { prevState, 'OPEN', failures, 1 }
end

redis.call('HSET', key, 'state', 'CLOSED')
redis.call('PEXPIRE', key, cooldownMs * 4)
return { prevState, 'CLOSED', failures, 0 }
`;

export const CIRCUIT_RECORD_SUCCESS_LUA = `
local key = KEYS[1]
local prevState = redis.call('HGET', key, 'state') or 'CLOSED'
redis.call('HSET', key, 'state', 'CLOSED', 'failures', '0')
return { prevState, 'CLOSED', 0, 0 }
`;
