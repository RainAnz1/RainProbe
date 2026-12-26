import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TargetForm } from "@/components/TargetForm";
import { globalEscalationSteps, quietHoursTimeZone } from "@/lib/alert-rules";
import { getTargetById } from "@/lib/queries";
import { getTargetTags } from "@/lib/tags";
import { parsePositiveId } from "@/lib/validate";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "编辑监控" };

export default async function EditTargetPage({ params }: { params: Promise<{ id: string }> }) {
  const id = parsePositiveId((await params).id);
  if (id === null) notFound();
  const target = await getTargetById(id);
  if (!target) notFound();
  const tagIds = (await getTargetTags(target.id)).map((t) => t.id);
  // 保持主标签在首位，单改名称时不应因标签按名称排序而改变分组。
  const primaryIndex = target.tagId === null ? -1 : tagIds.indexOf(target.tagId);
  if (primaryIndex > 0) tagIds.unshift(...tagIds.splice(primaryIndex, 1));

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-6 text-lg font-semibold">编辑：{target.name}</h1>
      <TargetForm targetId={target.id} initial={{ ...target, tagIds }}
        quietTimeZone={quietHoursTimeZone()} escalationDefaults={globalEscalationSteps()} />
    </div>
  );
}
