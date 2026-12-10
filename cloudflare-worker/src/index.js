/** NutriPulse API Worker: CORS proxy for Open Food Facts, TheMealDB and optional USDA. */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Max-Age": "86400",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      ...CORS,
    },
  });
}

function nutrient(food, id) {
  const item = (food.foodNutrients || []).find(
    x => Number(x.nutrient?.id || x.nutrientId) === id
  );
  const value = item?.amount ?? item?.value;
  return value !== undefined && value !== null && Number.isFinite(Number(value))
    ? Number(value)
    : null;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }

    const url = new URL(request.url);

    if (url.pathname === "/") {
      return json({
        ok: true,
        service: "NutriPulse API",
        status: "online",
        health: "/health",
        routes: ["/foods/search?q=...", "/recipes/search?q=...", "/usda/search?q=..."],
      });
    }

    if (url.pathname === "/health") {
      return json({
        ok: true,
        service: "NutriPulse online data proxy",
        version: "2.1",
        routes: ["/foods/search", "/recipes/search", "/usda/search"],
      });
    }

    if (request.method !== "GET") {
      return json({ error: "Method not allowed" }, 405);
    }

    const query = (url.searchParams.get("q") || "").trim().slice(0, 100);
    if (query.length < 2) {
      return json({ error: "Query must contain at least 2 characters" }, 400);
    }

    try {
      if (url.pathname === "/foods/search") {
        const api = new URL("https://world.openfoodfacts.org/api/v2/search");
        api.searchParams.set("search_terms", query);
        api.searchParams.set("page_size", "40");
        api.searchParams.set(
          "fields",
          "code,product_name,product_name_cs,generic_name,generic_name_cs,brands,categories,image_front_small_url,image_url,nutriments,additives_tags,nova_group"
        );
        api.searchParams.set("lc", "cs");

        const response = await fetch(api, {
          headers: {
            Accept: "application/json",
            "User-Agent": "NutriPulse/1.1 (personal nutrition app)",
          },
        });
        if (!response.ok) {
          return json({ error: `Open Food Facts HTTP ${response.status}` }, 502);
        }

        const data = await response.json();
        const products = (data.products || [])
          .map(product => {
            const n = product.nutriments || {};
            let kcal = Number(n["energy-kcal_100g"] ?? 0);
            if (!kcal && Number(n["energy-kj_100g"])) {
              kcal = Number(n["energy-kj_100g"]) / 4.184;
            }
            return {
              id: "off_" + (product.code || ""),
              code: product.code || "",
              name:
                product.product_name_cs ||
                product.product_name ||
                product.generic_name_cs ||
                product.generic_name ||
                "",
              brand: (product.brands || "").split(",")[0].trim(),
              category: product.categories || "Online katalog",
              kcal: Number.isFinite(kcal) ? kcal : null,
              p: n.proteins_100g ?? null,
              c: n.carbohydrates_100g ?? null,
              f: n.fat_100g ?? null,
              fib: n.fiber_100g ?? null,
              sugar: n.sugars_100g ?? null,
              salt: n.salt_100g ?? null,
              satFat: n["saturated-fat_100g"] ?? null,
              photoUrl: product.image_front_small_url || product.image_url || "",
              source: "Open Food Facts",
              sourceUrl: product.code
                ? "https://world.openfoodfacts.org/product/" + product.code
                : "https://world.openfoodfacts.org",
            };
          })
          .filter(
            item =>
              item.name &&
              item.kcal !== null &&
              item.kcal >= 0 &&
              item.kcal <= 1000
          );

        return json({
          products,
          source: "Open Food Facts",
          basis: "per 100 g",
        });
      }

      if (url.pathname === "/recipes/search") {
        const api =
          "https://www.themealdb.com/api/json/v1/1/search.php?s=" +
          encodeURIComponent(query);
        const response = await fetch(api, {
          headers: {
            Accept: "application/json",
            "User-Agent": "NutriPulse/1.1 (personal nutrition app)",
          },
        });
        if (!response.ok) {
          return json({ error: `TheMealDB HTTP ${response.status}` }, 502);
        }
        const data = await response.json();
        return json({
          meals: data.meals || [],
          source: "TheMealDB",
          nutritionProvided: false,
        });
      }

      if (url.pathname === "/usda/search") {
        if (!env.USDA_API_KEY) {
          return json({ error: "Missing USDA_API_KEY Worker secret" }, 503);
        }

        const api = new URL("https://api.nal.usda.gov/fdc/v1/foods/search");
        api.searchParams.set("api_key", env.USDA_API_KEY);
        const response = await fetch(api, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            query,
            pageSize: 15,
            dataType: ["Foundation", "SR Legacy", "Branded"],
          }),
        });
        if (!response.ok) {
          return json({ error: `USDA HTTP ${response.status}` }, 502);
        }

        const data = await response.json();
        const foods = (data.foods || []).map(food => ({
          fdcId: food.fdcId,
          description: food.description || "Unnamed food",
          brandOwner: food.brandOwner || "",
          dataType: food.dataType || "",
          kcal: nutrient(food, 1008),
          protein: nutrient(food, 1003),
          carbs: nutrient(food, 1005),
          fat: nutrient(food, 1004),
          fiber: nutrient(food, 1079),
          sugar: nutrient(food, 2000),
          sodium: nutrient(food, 1093),
        }));

        return json({
          foods,
          totalHits: data.totalHits || 0,
          source: "USDA FoodData Central",
          basis: "per 100 g",
        });
      }

      return json({ error: "Not found" }, 404);
    } catch (error) {
      return json(
        { error: "Upstream request failed", detail: String(error).slice(0, 160) },
        502
      );
    }
  },
};
