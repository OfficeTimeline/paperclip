import { useMutation, useQuery } from "@tanstack/react-query";
import { authApi } from "@/api/auth";
import { healthApi } from "@/api/health";
import { queryKeys } from "@/lib/queryKeys";
import { useSearchParams } from "@/lib/router";
import { Button } from "@/components/ui/button";

export function MicrosoftButton({ action, returnTo, required = false }: {
  action: "sign-in" | "link";
  returnTo: string;
  required?: boolean;
}) {
  const [params] = useSearchParams();
  const start = useMutation({ mutationFn: () => authApi.startMicrosoft(action, returnTo) });
  const linking = action === "link";
  return (
    <div className="space-y-2">
      <Button
        type="button"
        className={linking ? undefined : "w-full"}
        variant={required ? "default" : "outline"}
        disabled={start.isPending}
        onClick={() => start.mutate()}
      >
        {start.isPending ? "Opening Microsoft…" : linking ? "Link Microsoft account" : "Sign in with Microsoft"}
      </Button>
      {(start.isError || params.get("microsoft") === "failed") && (
        <p role="alert" className="text-sm text-destructive">
          {linking
            ? "Couldn’t link Microsoft. Check that your work email matches your Paperclip email and try again."
            : "Microsoft sign-in didn’t finish. Use a linked work account or contact your administrator."}
        </p>
      )}
    </div>
  );
}

export function MicrosoftAccountLink({ userId }: { userId: string }) {
  const health = useQuery({ queryKey: queryKeys.health, queryFn: () => healthApi.get() });
  const mode = health.data?.entraMode;
  const linked = useQuery({
    queryKey: queryKeys.auth.microsoftLinked(userId),
    queryFn: () => authApi.isMicrosoftLinked(),
    enabled: Boolean(mode),
  });
  if (!mode || health.data?.cloud) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium">Microsoft sign-in</h2>
      {linked.data === undefined ? (
        linked.isPending ? (
          <p className="text-sm text-muted-foreground">Checking account…</p>
        ) : (
          <Button type="button" variant="outline" onClick={() => void linked.refetch()}>Retry account check</Button>
        )
      ) : linked.data ? (
        <p className="text-sm text-muted-foreground">Microsoft account linked</p>
      ) : mode === "optional" ? (
        <>
          <p className="text-sm text-muted-foreground">Use the work account that matches your Paperclip email.</p>
          <MicrosoftButton action="link" returnTo={window.location.pathname} />
        </>
      ) : (
        <p role="alert">Contact your administrator to link your Microsoft account.</p>
      )}
    </section>
  );
}
