const path = require('path');

// Where the app keeps files next to the database: session secret, product
// photos, signatures, the customer-display key. Defaults to backend/data
// (the Docker volume mount). The Windows desktop build sets DATA_DIR to
// C:\ProgramData\Storely POS\data so data survives reinstalls and upgrades.
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', '..', 'data');

module.exports = { DATA_DIR };
