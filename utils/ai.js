const { GoogleGenerativeAI } = require("@google/generative-ai");

let model;

if (!process.env.GEMINI_API_KEY) {
    console.warn("WARNING: GEMINI_API_KEY missing in environment variables. Crop AI Hub will be unavailable.");
} else {
    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
}

module.exports = {
    getCropDetails: async (cropName) => {
        if (!model) {
            throw new Error("Gemini AI service is not configured.");
        }

        const safeCrop = String(cropName || "").replace(/[\r\n<>`]/g, " ").trim().slice(0, 80);
        const prompt = `
Generate a clear and practical agricultural and crop-residue reuse report for the crop: "${safeCrop}".

## 1. Ideal Growing Conditions
- Soil
- Temperature
- pH
- Rainfall

## 2. Best Sowing Season
- Indian context

## 3. Common Diseases & Pests
- Diseases
- Pests
- Organic control
- Chemical control

## 4. Market & Residue Reuse Insights
- Demand
- Price trend
- Potential agricultural waste uses

## 5. Harvesting Tips
`;

        try {
            const result = await model.generateContent(prompt);
            const response = await result.response;
            return response.text();
        } catch (err) {
            console.error("Gemini API error:", err && err.message ? err.message : "Unknown error");
            throw new Error("Crop AI generation failed.");
        }
    }
};
