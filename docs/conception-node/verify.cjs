const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8')
const ajv = new (require('ajv'))()
require('ajv-formats')(ajv)
const api = require('yaml').parse(read('openapi.yaml'))
function checkRefs(value) {
  if (!value || typeof value !== 'object') return
  if (value.$ref) assert(value.$ref.split('/').slice(1).reduce((o,k)=>o?.[k],api),value.$ref)
  Object.values(value).forEach(checkRefs)
}
checkRefs(api)
const hold = ajv.compile(api.components.schemas.Hold)
const sample = api.paths['/orders'].post.requestBody.content['application/json'].example
assert(hold(sample))
assert(!hold({...sample, total_cents: 1}))
assert(!hold({...sample, items: []}))
assert(!hold({...sample, items:[{...sample.items[0], quantity:0}]}))
const schema = JSON.parse(read('messages.schema.json'))
const validate = ajv.compile(schema)
const example = JSON.parse(read('payment-captured.json'))
assert(validate(example), ajv.errorsText(validate.errors))
for (const bad of [{schema_version:2},{type:'Unknown'},{message_id:'invalid'},{payload:{...example.payload,amount_cents:-1}},{payload:{...example.payload,currency:'EUR'}}]) {
  assert(!validate({...example,...bad}))
}
const types = schema.oneOf.map(x=>x.properties.type.const)
assert.equal(new Set(types).size,types.length)
assert.deepEqual(read('05-contrats.md').split('\n').filter(x=>/^\| [A-Z]/.test(x)).slice(1).map(x=>x.split(' | ')[0].slice(2)),types)
for (const file of fs.readdirSync(__dirname).filter(x=>x.endsWith('.md'))) {
  const text = read(file)
  for (const [,target] of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) if (!target.startsWith("http://") && !target.startsWith("https://")) assert(fs.existsSync(path.join(__dirname,target)),target)
  assert.equal((text.match(/^```/gm)||[]).length%2,0,file)
}
console.log('OK — références HTTP, exemples de réservation et paiement, '+types.length+' messages, liens locaux.')
