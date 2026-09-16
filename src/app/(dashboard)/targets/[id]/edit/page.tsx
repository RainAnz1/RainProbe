import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TargetForm } from "@/components/TargetForm";
import { getTargetById } from "@/lib/queries";
import { getTargetTags } from "@/lib/tags";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "编辑监控" };

export default async function EditTargetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const target = await getTargetById(Number(id));
  if (!target) notFound();
  const tagIds = (await getTargetTags(target.id)).map((t) => t.id);

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-6 text-lg font-semibold">编辑：{target.name}</h1>
      <TargetForm targetId={target.id} initial={{ ...target, tagIds }} />
    </div>
  );
}
