import { GoogleGenAI } from "@google/genai";
import { LocalIndex } from "vectra";
import fs from "fs";
import path from "path";
import csv from "csv-parser";
import dotenv from "dotenv";

dotenv.config();

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const INDEX_PATH = path.resolve(process.env.CHROMA_DB_PATH || "./chroma_db");

const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

async function ingest() {
  try {
    console.log("Initializing local vector index...");
    const index = new LocalIndex(INDEX_PATH);
    if (!(await index.isIndexCreated())) {
      await index.createIndex();
    }

    const products = [];
    
    // Read CSV file
    await new Promise((resolve, reject) => {
      fs.createReadStream("products.csv")
        .pipe(csv())
        .on("data", (row) => products.push(row))
        .on("end", resolve)
        .on("error", reject);
    });

    console.log(`Found ${products.length} products to ingest.`);

    for (let i = 0; i < products.length; i++) {
      const product = products[i];
      console.log(`Processing product ${i + 1}/${products.length}: ${product["Product Name"]}`);

      // Combine text fields as specified
      const textToEmbed = `
        Product Name: ${product["Product Name"]}
        Brand: ${product["Brand"]}
        Category: ${product["Category"]}
        Gender: ${product["Gender"]}
        Color: ${product["Color"]}
        Size Range: ${product["Size Range"]}
        Price (USD): ${product["Price (USD)"]}
        Rating: ${product["Rating"]}
        Description: ${product["Description"]}
      `.trim();

      // Load and convert image to base64
      const imagePath = path.join("images", product["Image File"]);
      const ext = path.extname(imagePath).toLowerCase();
      const mimeType = ext === ".png" ? "image/png" : "image/jpeg";
      
      let imgBase64 = "";
      try {
        imgBase64 = fs.readFileSync(imagePath, { encoding: "base64" });
      } catch (err) {
        console.warn(`Could not find image at ${imagePath}, skipping image part for this product.`);
      }

      // Generate multimodal embedding
      const parts = [{ text: textToEmbed }];
      if (imgBase64) {
        parts.push({
          inlineData: {
            mimeType: mimeType,
            data: imgBase64,
          },
        });
      }

      console.log(`Sending embedding request for ${product["Product Name"]}...`);
      let embedding;
      try {
        const response = await ai.models.embedContent({
          model: "gemini-embedding-2-preview",
          contents: { parts }
        });
        embedding = response.embeddings[0].values;
      } catch (embedError) {
        console.warn(`Multimodal embedding failed for ${product["Product Name"]}, falling back to text-only:`, embedError.message);
        const textResponse = await ai.models.embedContent({
          model: "gemini-embedding-2-preview",
          contents: { parts: [{ text: textToEmbed }] }
        });
        embedding = textResponse.embeddings[0].values;
      }

      // Store in local index
      await index.insertItem({
        vector: embedding,
        metadata: product
      });

      console.log(`Successfully ingested: ${product["Product Name"]}`);
    }

    console.log("Ingestion completed successfully!");
  } catch (error) {
    console.error("Error during ingestion:", error);
  }
}

ingest();
