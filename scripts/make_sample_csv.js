// Writes public/samples/sample_transactions.csv: one synthetic ledger (engine.generate, seed 2029) in MuleScope's native CSV layout.
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const C = require('../public/csvimport.js');
const seed = +(process.argv[2] || 2029);
const csv = C.toCSV(E.generate({ seed }));
const out = path.join(__dirname, '..', 'public', 'samples', 'sample_transactions.csv');
fs.writeFileSync(out, csv);
console.log(`wrote ${out}: ${csv.split('\n').length - 2} transactions, ${(csv.length / 1048576).toFixed(2)} MB`);
