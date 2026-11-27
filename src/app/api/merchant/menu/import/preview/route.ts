import { NextRequest, NextResponse } from "next/server";
import { MENU_IMPORT_LIMITS } from "@/lib/menu-import-core";
import { createMenuImportPreview, MenuImportValidationError } from "@/lib/menu-import";
import { ApiError, fail, rateLimit, requireBusiness, sameOrigin } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    sameOrigin(request);
    await rateLimit(request, "menu-import-preview", 10, 60_000);
    const { user, business, role } = await requireBusiness("menu.write");
    const contentType = request.headers.get("content-type") ?? "";
    if (!/^multipart\/form-data\b/i.test(contentType)) throw new ApiError("Upload the menu as multipart form data.", 415);
    const declared = Number(request.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MENU_IMPORT_LIMITS.fileBytes + 64 * 1024) {
      throw new ApiError("CSV files must be 5 MB or smaller.", 413);
    }

    const form = await request.formData();
    const entry = form.get("file");
    if (!entry || typeof entry === "string" || typeof (entry as File).arrayBuffer !== "function") {
      throw new ApiError("Choose a CSV file to upload.", 400);
    }
    const file = entry as File;
    if (file.size > MENU_IMPORT_LIMITS.fileBytes) throw new ApiError("CSV files must be 5 MB or smaller.", 413);
    const fileBytes = new Uint8Array(await file.arrayBuffer());
    if (!fileBytes.byteLength) throw new ApiError("The CSV file is empty.", 400);

    const preview = await createMenuImportPreview({
      business, role, userId: user.id, fileBytes,
      fileName: file.name || "menu.csv", request,
    });
    return NextResponse.json(preview, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof MenuImportValidationError) {
      return NextResponse.json(
        { error: error.message, code: error.code, issues: error.issues },
        { status: error.status },
      );
    }
    return fail(error, request);
  }
}
