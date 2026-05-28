
// Automated color validation test script
const http = require('http');

console.log('=== ShopSage Color Validation Test ===\n');

// Product colors from dataset
const productColors = {
  "SpeedBurst Elite": "Yellow",
  "UrbanStep Loafer": "Tan",
  "ComfortStride Casual": "Sand",
  "ElegantStep Oxford": "Black",
  "WinterHike Boot": "Dark Brown",
  "TrailBlaze XT": "Olive",
  "CitySneak Classic": "White",
  "PowerLift Trainer": "Grey",
  "LuxeLoafer Premium": "Cognac",
  "WorkPro Steel Toe": "Charcoal",
  "OfficeEase Loafer": "Navy",
  "Fashionista Pump": "Burgundy",
  "TrailRunner Pro": "Silver"
};

const testQueries = [
  "show me green footwear",
  "show me black footwear",
  "show me white sneakers",
  "show me orange shoes",
  "show me yellow footwear",
  "show me navy loafers",
  "show me burgundy formal shoes",
  "show me olive sneakers",
  "show me grey trainers",
  "show me silver running shoes",
  "show me charcoal boots",
  "show me tan casual shoes",
  "show me brown formal shoes"
];

const colorGroups = {
  "black": ["black"],
  "white": ["white"],
  "brown": ["brown", "dark brown", "cognac"],
  "navy": ["navy"],
  "grey": ["grey", "silver", "charcoal"],
  "yellow": ["yellow"],
  "green": ["green", "olive"],
  "sand": ["sand", "tan"],
  "burgundy": ["burgundy"]
};

function makeRequest(query) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({ message: query });
    const options = {
      hostname: 'localhost',
      port: 3000,
      path: '/chat',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(body)); }
        catch (e) { reject(e); }
      });
    });

    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function runTests() {
  let passed = 0;
  let failed = 0;

  for (let query of testQueries) {
    console.log(`📝 Testing Query: "${query}"`);
    try {
      const response = await makeRequest(query);
      const products = response.products || [];

      // Find requested color
      let requestedColor = null;
      let requestedGroup = null;
      const queryLower = query.toLowerCase();
      const allColors = Object.keys(colorGroups).concat(Object.values(colorGroups).flat());
      for (const c of allColors) {
        if (queryLower.includes(c)) {
          requestedColor = c;
          for (const [group, members] of Object.entries(colorGroups)) {
            if (members.includes(c) || c === group) {
              requestedGroup = group;
              break;
            }
          }
          break;
        }
      }

      console.log(`  🎯 Detected Requested Color: ${requestedColor || "N/A"}, Group: ${requestedGroup || "N/A"}`);

      // Check returned products' colors
      let hasExactMatch = false;
      let hasGroupMatch = false;
      console.log(`  👟 Returned Products:`);
      for (const p of products) {
        const prodColor = productColors[p["Product Name"]];
        const prodColorLower = prodColor.toLowerCase();
        
        const isExactMatch = requestedColor && (prodColorLower === requestedColor.toLowerCase());
        const isGroupMatch = requestedGroup && colorGroups[requestedGroup]?.some(gc => gc.toLowerCase() === prodColorLower);
        
        if (isExactMatch) hasExactMatch = true;
        if (isGroupMatch) hasGroupMatch = true;

        console.log(`    ${p["Product Name"]} - ${prodColor} - Exact: ${isExactMatch ? "✅" : "❌"}, Group: ${isGroupMatch ? "✅" : "❌"}`);
      }

      if (requestedColor) {
        if (hasExactMatch) {
          console.log(`  ✅ PASS: Exact color match found\n`);
          passed++;
        } else if (hasGroupMatch) {
          console.log(`  ✅ PASS: Color group match found\n`);
          passed++;
        } else {
          console.log(`  ❌ FAIL: No color match found\n`);
          failed++;
        }
      } else {
        console.log(`  ⚠️  No specific color detected in query\n`);
      }

      // Wait to avoid hitting rate limits
      await new Promise(r => setTimeout(r, 1000));

    } catch (e) {
      console.log(`  ❌ FAIL: Request error - ${e.message}\n`);
      failed++;
    }
  }

  console.log('\n=== Final Validation Report ===');
  console.log(`Total Tests: ${testQueries.length}`);
  console.log(`✅ Passed: ${passed}`);
  console.log(`❌ Failed: ${failed}`);
  console.log('===============================');
}

runTests();
