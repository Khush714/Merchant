import MerchantApp from "@/components/merchant-app";
import { getInitialData } from "./initial-data";

export default async function HomePage() {
  const initialData = await getInitialData();
  return <MerchantApp initialData={initialData} />;
}
