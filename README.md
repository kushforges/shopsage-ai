# ShopSage AI

A multimodal AI shopping assistant for footwear, built with Node.js, Gemini, and Vectra.

## Features
- Text search for shoes by style, color, category
- Image search for similar shoes
- Budget-aware ranking
- Honest, transparent recommendations
- Clean, modern UI

## Tech Stack
- **Backend**: Node.js + Express
- **AI**: Google Gemini (embeddings + generation)
- **Vector DB**: Vectra (local storage)
- **Frontend**: Vanilla HTML/CSS/JS

## Getting Started

### Prerequisites
- Node.js (v18+)
- A Google Gemini API key (get one at [aistudio.google.com](https://aistudio.google.com/))

### Setup
1. Clone the repo:
   ```bash
   git clone https://github.com/kushforges/shopsage-ai.git
   cd shopsage-ai
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Configure environment variables:
   - Copy `.env.example` to `.env`
   - Add your Gemini API key to `.env`
4. Ingest product data (if needed):
   ```bash
   node ingest.js
   ```
5. Start the server:
   ```bash
   npm start
   ```
6. Open [http://localhost:3000](http://localhost:3000) in your browser!

## Contributing
Feel free to open issues or submit PRs!
