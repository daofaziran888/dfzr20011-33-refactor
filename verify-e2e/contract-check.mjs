const base = 'http://127.0.0.1:8000'
const batch = [
  { _module: 'photo', _client_key: 'curl-A', 拍摄位置: '岸边A', 拍摄时间: '2026-12-01', 图片描述: 'A' },
  { _module: 'photo', _client_key: 'curl-B', 拍摄位置: '岸边B', 拍摄时间: '2026-12-01', 图片描述: 'B' },
]
let r = await fetch(base + '/api/offline/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batch }) })
let j = await r.json()
console.log('first:', JSON.stringify({ synced: j.synced, failed: j.failed, outcomes: j.outcomes.map(o => ({ k: o.clientKey, ok: o.ok, id: o.id, msg: o.message, dup: o.duplicate })) }))
r = await fetch(base + '/api/offline/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batch: [batch[0]] }) })
j = await r.json()
console.log('redeliver A:', JSON.stringify(j.outcomes[0]))
const photos = await (await fetch(base + '/api/photo?size=200')).json()
const aRows = photos.items.filter(p => p['拍摄位置'] === '岸边A')
const bRows = photos.items.filter(p => p['拍摄位置'] === '岸边B')
console.log('A rows:', aRows.length, 'B rows:', bRows.length, 'A id:', aRows[0]?.id, 'clientkey stamp:', aRows[0]?._client_key)
// archive A via receipt id
const aid = aRows[0].id
const ar = await fetch(base + `/api/photo/${aid}/actions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: '归档影像' }) })
console.log('archive A:', JSON.stringify(await ar.json()))
const after = await (await fetch(base + `/api/photo/${aid}`)).json()
console.log('A status now:', after.status)
