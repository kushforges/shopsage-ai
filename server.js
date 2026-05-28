import express from "express";
import multer from "multer";
import { GoogleGenAI } from "@google/genai";
import { LocalIndex } from "vectra";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import cors from "cors";

dotenv.config();

const app = express();
const upload = multer({ dest: "uploads/" });
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const INDEX_PATH = path.resolve(process.env.CHROMA_DB_PATH || "./chroma_db");

const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
const index = new LocalIndex(INDEX_PATH);

// In-memory cache for embeddings and responses
const embeddingCache = new Map();
const responseCache = new Map();

// Helper for sleep/delay
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Wrapper for Gemini calls with retry logic
async function callGemini(apiCall, maxRetries = 3) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`API Call Attempt ${attempt}/${maxRetries}...`);
      return await apiCall();
    } catch (error) {
      lastError = error;
      if (error.status === 429) {
        const delay = error.details?.[0]?.retryDelay ? parseInt(error.details[0].retryDelay) * 1000 : 5000;
        console.warn(`Rate limit (429) hit. Retrying in ${delay}ms...`);
        await sleep(delay);
        continue;
      }
      // If not 429, throw immediately
      throw error;
    }
  }
  throw lastError;
}

// Test Gemini connectivity
async function testGemini() {
  try {
    const result = await callGemini(() => ai.models.generateContent({
      model: "gemini-flash-latest",
      contents: [{ role: "user", parts: [{ text: "Say 'ShopSage is online!'" }] }]
    }));
    const text = result.candidates[0].content.parts[0].text;
    console.log("Gemini Test Response:", text.trim());
  } catch (error) {
    console.error("Gemini Test Failed:", error.message);
  }
}
testGemini();

app.use(cors());
app.use(express.json());
app.use(express.static("public"));
app.use("/images", express.static("images"));

app.post("/chat", upload.single("image"), async (req, res) => {
  const requestStartTime = Date.now();
  try {
    const { message } = req.body;
    const imageFile = req.file;
    const queryKey = message ? message.trim().toLowerCase() : null;

    console.log("\n=================== NEW QUERY ===================");
    console.log(`Timestamp: ${new Date().toISOString()}`);
    console.log(`Incoming message: ${message || "[No text]"}`);
    if (imageFile) console.log(`Incoming image: ${imageFile.originalname} (${imageFile.mimetype}, size: ${(imageFile.size / 1024).toFixed(2)} KB)`);

    // PRODUCT_QUERY Detection Logic
    const qLower = (message || "").toLowerCase();
    const productKeywords = [
      "shoe", "shoes", "sneaker", "sneakers", "boot", "boots", "loafer", "loafers", 
      "brogue", "chelsea", "trainer", "trainers", "run", "gym", "footwear",
      "buy", "find", "recommend", "need", "look", "shop", "price", "cost", "sale",
      "black", "brown", "white", "blue", "grey", "tan", "cognac", "olive", "yellow", "orange", "navy", "burgundy", "silver", "charcoal", "sand", "green", "red", "pink", "purple",
      "formal", "office", "business", "work", "sport", "athletic", "outdoor", "casual",
      "premium", "cheap", "affordable", "expensive", "luxury", "under", "over"
    ];

    const isProductQuery = imageFile || productKeywords.some(kw => qLower.includes(kw));
    console.log(`Detected Type: ${isProductQuery ? "PRODUCT_QUERY" : "NON_PRODUCT_QUERY"}`);

    if (!isProductQuery) {
      console.log("Handling as NON_PRODUCT_QUERY with guided UX message.");
      return res.json({
        recommendation: "I'm ShopSage, your personal shoe assistant! 👟\nI can help you find shoes by description or even from an image you upload. Try asking something like:\n\n• black formal shoes\n• gym sneakers under $120\n• premium shoes for office",
        products: []
      });
    }

    // Check response cache for text-only queries
    if (queryKey && !imageFile && responseCache.has(queryKey)) {
      const cacheTime = Date.now() - requestStartTime;
      console.log(`⚡ Cache hit! Response from cache (${cacheTime}ms)`);
      return res.json(responseCache.get(queryKey));
    }

    // 1. Embed user query (multimodal)
    let queryEmbedding;
    const embedStartTime = Date.now();
    if (queryKey && !imageFile && embeddingCache.has(queryKey)) {
      console.log(`⚡ Cache hit for embedding`);
      queryEmbedding = embeddingCache.get(queryKey);
    } else {
      const parts = [];
      
      // Determine if it's an image-only or image-priority query
      const isSimilarQuery = qLower.includes("similar") || qLower.includes("like this") || qLower.includes("this");
      
      if (imageFile) {
        console.log("IMAGE RECEIVED:", true);
        console.log("IMAGE MODE: ON");
        
        const imgBase64 = fs.readFileSync(imageFile.path, { encoding: "base64" });
        console.log(`Base64 image length: ${imgBase64.length}`);

        // Backend validation
        if (!imgBase64 || imgBase64.length < 100) {
          throw new Error("Invalid image data");
        }
        
        // If it's a "similar" query, we only use the image. Otherwise, we include text if it's substantial.
        if (isSimilarQuery) {
          console.log("Detected 'similar' query - using image-only signal.");
        } else if (message && message.trim().length > 3) {
          parts.push({ text: message });
        }
        
        parts.push({
          inlineData: {
            mimeType: imageFile.mimetype,
            data: imgBase64,
          },
        });
      } else {
        console.log("IMAGE RECEIVED:", false);
        console.log("IMAGE MODE: OFF");
        if (message) {
          parts.push({ text: message });
        }
      }

      if (parts.length === 0) {
        return res.status(400).json({ error: "Empty query" });
      }

      console.log("Generating multimodal embedding...");
      let embedResponse;
      try {
        embedResponse = await callGemini(() => ai.models.embedContent({
          model: "gemini-embedding-2-preview",
          contents: { parts }
        }));
      } catch (error) {
        if (imageFile) {
          console.warn("Multimodal embedding failed, falling back to text-only search:", error.message);
          // Fallback: try embedding with text only
          embedResponse = await callGemini(() => ai.models.embedContent({
            model: "gemini-embedding-2-preview",
            contents: { parts: [{ text: message || "shoes" }] }
          }));
        } else {
          throw error;
        }
      }
      
      if (!embedResponse || !embedResponse.embeddings || embedResponse.embeddings.length === 0) {
        throw new Error("Failed to generate embedding: empty response from Gemini");
      }
      
      queryEmbedding = embedResponse.embeddings[0].values;
      const embedTime = Date.now() - embedStartTime;
      console.log(`✅ Embedding generated in ${embedTime}ms`);
      
      // Cache the embedding if it's text-only
      if (queryKey && !imageFile) {
        embeddingCache.set(queryKey, queryEmbedding);
      }
    }

    // 2. Search local index
    const searchStartTime = Date.now();
    console.log("Searching local vector index...");
    const rawResults = await index.queryItems(queryEmbedding, 15); // Get more initially for dedup
    const searchTime = Date.now() - searchStartTime;
    console.log(`🔍 Search complete in ${searchTime}ms, ${rawResults.length} items`);

    // ------------------------------
    // ADVANCED RERANKING & FILTERING
    // ------------------------------
    console.log("Starting advanced reranking and filtering...");
    const metaLower = (str) => (str || "").toLowerCase();

    // Extract intent from query
    const intent = {
      formal: qLower.includes("formal") || qLower.includes("office") || qLower.includes("business") || qLower.includes("work"),
      sneaker: qLower.includes("sneaker") || qLower.includes("gym") || qLower.includes("trainer") || qLower.includes("run"),
      boot: qLower.includes("boot") || qLower.includes("winter") || qLower.includes("hike") || qLower.includes("trail"),
      loafer: qLower.includes("loafer") || qLower.includes("slip-on"),
      premium: qLower.includes("premium") || qLower.includes("luxury") || qLower.includes("elite") || qLower.includes("expensive"),
      budget: qLower.includes("affordable") || qLower.includes("cheap") || qLower.includes("budget"),
      color: null,
      maxPrice: null,
      minPrice: null,
      requestedCategory: null
    };

    // Determine requested category
    if (intent.formal) intent.requestedCategory = "formal";
    else if (intent.boot) intent.requestedCategory = "boot";
    else if (intent.sneaker) intent.requestedCategory = "sneaker";
    else if (intent.loafer) intent.requestedCategory = "loafer";

    // Color extraction with grouping
    const colorGroups = {
      "black": ["black"],
      "white": ["white"],
      "brown": ["brown", "dark brown", "cognac"],
      "navy": ["navy"],
      "grey": ["grey", "silver", "charcoal"],
      "yellow": ["yellow"],
      "green": ["green", "olive"],
      "sand": ["sand", "tan"],
      "burgundy": ["burgundy"],
      "orange": ["orange"],
      "red": ["red"],
      "pink": ["pink"],
      "purple": ["purple"],
      "blue": ["blue"]
    };
    const allColors = Object.keys(colorGroups).concat(Object.values(colorGroups).flat()).filter((v, i, a) => a.indexOf(v) === i);
    
    for (const c of allColors) {
      if (qLower.includes(c)) {
        intent.color = c;
        // Find which color group this is
        for (const [group, members] of Object.entries(colorGroups)) {
          if (members.includes(c) || c === group) {
            intent.colorGroup = group;
            break;
          }
        }
        break;
      }
    }
    console.log("Detected color group:", intent.colorGroup);

    // Price extraction (look for "under X" or "over X" or prices like $100 or 100 USD)
    const priceMatches = qLower.match(/(?:under|over|less than|more than|around|about)?\s*\$?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/);
    if (priceMatches) {
      const priceVal = parseFloat(priceMatches[1].replace(/,/g, ""));
      if (qLower.includes("under") || qLower.includes("less than")) {
        intent.maxPrice = priceVal;
      } else if (qLower.includes("over") || qLower.includes("more than")) {
        intent.minPrice = priceVal;
      } else {
        intent.maxPrice = priceVal + 20;
        intent.minPrice = priceVal - 20;
      }
    }
    console.log("Detected intent:", intent);

    let processedResults = rawResults.map(res => {
      const semanticScore = res.score;
      const meta = res.item.metadata;
      const category = metaLower(meta["Category"]);
      const color = metaLower(meta["Color"]);
      const price = parseFloat(meta["Price (USD)"]);
      const rating = parseFloat(meta["Rating"]);

      // Track mismatches
      const mismatches = {
        color: false,
        category: false,
        budget: false
      };

      // --------------------------
      // CONSTRAINT-PRIORITY SCORING (dominates semantic similarity)
      // Priority: Hard constraints > Category > Color > Budget > Premium > Rating > Semantic
      // --------------------------
      let constraintScore = 0;

      // --- 1. COLOR ---
      let productColorMatches = false;
      let colorExact = false;
      if (intent.color) {
        const reqColorLower = metaLower(intent.color);
        const reqGroupLower = intent.colorGroup ? metaLower(intent.colorGroup) : null;
        
        if (color === reqColorLower) {
          productColorMatches = true;
          colorExact = true;
        } else if (reqGroupLower && colorGroups[intent.colorGroup]) {
          for (const groupColor of colorGroups[intent.colorGroup]) {
            if (color === metaLower(groupColor)) {
              productColorMatches = true;
              break;
            }
          }
        }
      }
      
      if (intent.color && !productColorMatches) {
        constraintScore -= 100; // HARD penalty
        mismatches.color = true;
        console.log(`  🔴 Color MISMATCH: ${meta["Product Name"]} (${meta["Color"]})`);
      } else if (intent.color && productColorMatches) {
        if (colorExact) {
          constraintScore += 100;
          console.log(`  🟢 Exact Color MATCH: ${meta["Product Name"]} (${meta["Color"]})`);
        } else {
          constraintScore += 50;
          console.log(`  🟡 Color Group MATCH: ${meta["Product Name"]} (${meta["Color"]})`);
        }
      }

      // --- 2. CATEGORY ---
      if (intent.requestedCategory && category === intent.requestedCategory) {
        constraintScore += 80;
      } else if (intent.requestedCategory && category !== intent.requestedCategory) {
        constraintScore -= 80;
        mismatches.category = true;
      }

      // --- 3. BUDGET ---
      let budgetOk = true;
      if (intent.maxPrice && price > intent.maxPrice) budgetOk = false;
      if (intent.minPrice && price < intent.minPrice) budgetOk = false;
      if (budgetOk && (intent.maxPrice || intent.minPrice)) {
        constraintScore += 70;
        mismatches.budget = false;
      } else if ((intent.maxPrice || intent.minPrice)) {
        mismatches.budget = !budgetOk; // Only true if actually over/under
      }

      // --- 4. PREMIUM/QUALITY ---
      if (intent.premium) {
        if (rating >=4.7) constraintScore += 20;
        if (price >=150) constraintScore += 15;
      } else if (intent.budget && price <=100) {
        constraintScore += 20;
      }

      // --- 5. RATING ---
      if (rating >=4.8) constraintScore += 10;
      else if (rating >=4.5) constraintScore += 5;

      // --- FINAL SCORE: Constraint (high weight) + Semantic (low weight) ---
      const finalScore = (constraintScore * 10) + semanticScore;

      return { ...res, score: finalScore, mismatches, product: meta, constraintScore };
    });

    // Sort by boosted score
    processedResults.sort((a, b) => b.score - a.score);

    // DEDUPLICATION
    const uniqueResults = [];
    const seen = new Set();
    for (const res of processedResults) {
      const prodId = res.product["Product ID"];
      if (!seen.has(prodId)) {
        seen.add(prodId);
        uniqueResults.push(res);
      }
    }
    console.log(`Deduplication: ${processedResults.length} -> ${uniqueResults.length} products.`);

    // --------------------------
    // HARD BUDGET FILTERING FIRST
    // --------------------------
    let filteredResults = uniqueResults;
    let budgetFallback = false;
    
    if (intent.maxPrice) {
      console.log(`\n💰 Applying HARD max budget filter: <= $${intent.maxPrice}`);
      const budgetMatches = uniqueResults.filter(r => parseFloat(r.product["Price (USD)"]) <= intent.maxPrice);
      console.log(`  Exact budget matches: ${budgetMatches.length}`);
      
      if (budgetMatches.length >= 1) {
        filteredResults = budgetMatches;
        console.log(`  Keeping only budget-compliant products`);
      } else {
        console.log(`  ⚠️ NO exact budget matches found - will use budget fallback`);
        budgetFallback = true;
        // For fallback, still rank budget matches (even over) lower
        filteredResults = uniqueResults.map(r => {
          if (parseFloat(r.product["Price (USD)"]) > intent.maxPrice) {
            return { ...r, score: r.score - 0.3 };
          }
          return r;
        }).sort((a, b) => b.score - a.score);
      }
    }

    // Filter low relevance products (for text queries)
    let finalResults = filteredResults;
    if (!imageFile) {
      // Since scores are now dominated by constraint points, we don't filter based on old semantic threshold
      finalResults = filteredResults;
    }
    console.log(`Filtered to ${finalResults.length} items after relevance filter.`);

    // Fallback if needed
    if (finalResults.length === 0) {
      console.log("No strong matches found, falling back to top results.");
      finalResults = filteredResults.slice(0, 3);
    } else {
      finalResults = finalResults.slice(0, 3);
    }
    
    // Update mismatches for fallback budget items
    finalResults = finalResults.map(r => {
      if (intent.maxPrice && parseFloat(r.product["Price (USD)"]) > intent.maxPrice) {
        return { ...r, mismatches: { ...r.mismatches, budget: true } };
      }
      return r;
    });

    const topProducts = finalResults.map(r => r.product);
    
    // --------------------------
    // FINAL VALIDATION LOGS (COLOR + BUDGET)
    // --------------------------
    console.log(`\n📊 ============== VALIDATION REPORT ==============`);
    if (intent.color) {
      console.log(`  Requested Color: ${intent.color}`);
      console.log(`  Requested Color Group: ${intent.colorGroup || "N/A"}`);
      const finalColors = finalResults.map((r, idx) => {
        return `${idx+1}. ${r.product["Product Name"]} (${r.product["Color"]})`;
      });
      console.log(`  Final Product Colors: ${finalColors.join(", ")}`);
      
      // Check if we have any exact matches first
      const exactMatch = finalResults.some(r => metaLower(r.product["Color"]) === metaLower(intent.color));
      const groupMatch = finalResults.some(r => {
        if (!intent.colorGroup) return false;
        const prodColor = metaLower(r.product["Color"]);
        return colorGroups[intent.colorGroup].some(gc => metaLower(gc) === prodColor);
      });
      
      console.log(`  ✅ Exact Color Match Found: ${exactMatch}`);
      console.log(`  ✅ Color Group Match Found: ${groupMatch}`);
    } else {
      console.log(`  No specific color requested in query`);
    }
    
    if (intent.maxPrice || intent.minPrice) {
      console.log(`\n  💰 Budget Constraints:`);
      if (intent.maxPrice) console.log(`    Max: $${intent.maxPrice}`);
      if (intent.minPrice) console.log(`    Min: $${intent.minPrice}`);
      const finalPrices = finalResults.map((r, idx) => {
        return `${idx+1}. ${r.product["Product Name"]} ($${r.product["Price (USD)"]})`;
      });
      console.log(`  Final Product Prices: ${finalPrices.join(", ")}`);
      const budgetCompliant = finalResults.filter(r => {
        let compliant = true;
        if (intent.maxPrice && parseFloat(r.product["Price (USD)"]) > intent.maxPrice) compliant = false;
        if (intent.minPrice && parseFloat(r.product["Price (USD)"]) < intent.minPrice) compliant = false;
        return compliant;
      }).length;
      console.log(`  ✅ Budget-Compliant Products in Results: ${budgetCompliant}/${finalResults.length}`);
    }
    console.log(`=====================================================\n`);
    
    console.log(`📦 Final products selected for ShopSage (${topProducts.length}):`);
    topProducts.forEach((p, idx) => {
      console.log(`  ${idx + 1}. ${p["Product Name"]} (Score: ${finalResults[idx].score.toFixed(4)}, Mismatches: ${JSON.stringify(finalResults[idx].mismatches)})`);
    });

    // 3. Generate recommendation with Gemini Flash
    const genStartTime = Date.now();
    
    // Prepare context with mismatches for Gemini
    const context = finalResults.map((res, idx) => {
      const p = res.product;
      return `
- Product: ${p["Product Name"]}
- Brand: ${p["Brand"]}
- Price: $${p["Price (USD)"]}
- Rating: ${p["Rating"]}
- Description: ${p["Description"]}
- Category: ${p["Category"]}
- Color: ${p["Color"]}
- Mismatches: Color=${res.mismatches.color}, Category=${res.mismatches.category}, Budget=${res.mismatches.budget}
`;
    }).join("\n");

    const responsePrefix = imageFile 
      ? "Here are matches based on your uploaded image:" 
      : "Here are matches based on your description:";

    const prompt = `
You are ShopSage, a friendly, knowledgeable shopping assistant who helps users find perfect shoes. 
Tone: conversational, enthusiastic but concise, honest and transparent about mismatches.

Context:
- User query: ${message || (imageFile ? "Uploaded an image of shoes they like" : "No text query")}
- ${imageFile ? "Image-based search mode" : "Text-based search mode"}
- Detected user preferences: ${JSON.stringify(intent)}

Available products (with mismatch indicators):
${context}

CRITICAL RULES:
1. START your reply EXACTLY with "${responsePrefix}"
2. For EACH PRODUCT: 
   - If there's ANY mismatch (color, category, budget), EXPLICITLY ACKNOWLEDGE it NATURALLY and explain why this product is still a great near-match
   - Example of natural mismatch acknowledgment: "We don’t have a green sneaker in stock right now, but this white option has a very similar sporty style"
   - If no mismatches, just explain the match
3. Mention 1 key differentiator per product
4. Keep each product blurb 1-2 lines MAX
5. End with an engaging question that invites the user to ask more

Format:
${responsePrefix}
• Product Name ($Price) — Mismatch acknowledgment (if any) + why it's still great
• Product Name ($Price) — Mismatch acknowledgment (if any) + why it's still great
• Product Name ($Price) — Mismatch acknowledgment (if any) + why it's still great

[Engaging follow-up question]
`;

    console.log("🤖 Generating AI recommendation...");
    let recommendation;
    try {
      const result = await callGemini(() => ai.models.generateContent({
        model: "gemini-flash-latest",
        contents: [{ role: "user", parts: [{ text: prompt }] }]
      }));
      
      if (!result || !result.candidates || result.candidates.length === 0) {
        throw new Error("Empty response from Gemini");
      }
      
      recommendation = result.candidates[0].content.parts[0].text;
      const genTime = Date.now() - genStartTime;
      console.log(`✅ AI generation complete in ${genTime}ms`);
    } catch (genError) {
      console.error("AI Generation failed, using graceful fallback:", genError.message);
      
      // Build a smarter fallback with explicit reasoning
      const responsePrefix = imageFile 
        ? "Here are matches based on your uploaded image:" 
        : "Here are matches based on your description:";
      
      const productLines = finalResults.map((res, idx) => {
        const p = res.product;
        const mismatchNotes = [];
        
        // Explicitly check color mismatch
        if (intent.color) {
          const pColor = metaLower(p["Color"]);
          const reqColor = metaLower(intent.color);
          const colorMatch = pColor === reqColor || 
            (intent.colorGroup && colorGroups[intent.colorGroup].some(gc => metaLower(gc) === pColor));
          if (!colorMatch) {
            mismatchNotes.push(`not ${intent.color} (it's ${p["Color"]})`);
          }
        }
        
        // Explicitly check category mismatch
        if (intent.requestedCategory) {
          const pCat = metaLower(p["Category"]);
          if (pCat !== intent.requestedCategory) {
            mismatchNotes.push(`not ${intent.requestedCategory}s (it's ${p["Category"]})`);
          }
        }
        
        // Explicitly check budget mismatch
        if (intent.maxPrice && parseFloat(p["Price (USD)"]) > intent.maxPrice) {
          mismatchNotes.push(`over budget of $${intent.maxPrice}`);
        }
        
        let reason = "";
        if (mismatchNotes.length > 0) {
          reason = `• ${p["Product Name"]} (${p["Brand"]}) — $${p["Price (USD)"]} — (Note: ${mismatchNotes.join(", ")}, but still a great match!)`;
        } else {
          reason = `• ${p["Product Name"]} (${p["Brand"]}) — $${p["Price (USD)"]} — Perfect match!`;
        }
        
        return reason;
      }).join("\n");
      
      recommendation = `${responsePrefix}\n\n${productLines}\n\nWould you like more details on any of these?`;
    }

    // Cleanup uploaded file (safe async)
    if (imageFile) {
      try {
        fs.unlink(imageFile.path, (err) => {
          if (err) console.warn('Warning: Could not delete temp file:', err.message);
        });
      } catch (cleanupErr) {
        console.warn('Warning: File cleanup failed:', cleanupErr.message);
      }
    }

    const finalResponse = {
      recommendation,
      products: topProducts,
      searchMode: imageFile ? "image" : "text"
    };

    // Cache the response if it's text-only
    if (queryKey && !imageFile) {
      responseCache.set(queryKey, finalResponse);
    }

    const totalTime = Date.now() - requestStartTime;
    console.log(`🎉 Request completed in ${totalTime}ms`);
    console.log("=============================================");
    res.json(finalResponse);
  } catch (error) {
    console.error("❌ FULL ERROR IN CHAT ENDPOINT:", error);
    res.status(500).json({ error: error.message || "Internal server error" });
  }
});

app.listen(PORT, () => {
  console.log(`ShopSage server running at http://localhost:${PORT}`);
}).on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Please terminate the process using this port and try again.`);
    process.exit(1);
  } else {
    console.error(`Failed to start server: ${err.message}`);
  }
});
