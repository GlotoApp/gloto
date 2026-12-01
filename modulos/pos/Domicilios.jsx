import { useEffect, useState } from "react";
import { Bike, Globe, Users } from "lucide-react";
import { supabase } from "../../src/lib/supabaseClient";
import SubLoading from "./SubLoading";

const Domicilios = () => {
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState("info");

  useEffect(() => {
    let active = true;

    const loadSettings = async () => {
      setLoading(true);
      const { data: authData, error: authError } = await supabase.auth.getUser();
      if (authError || !authData?.user?.id) {
        if (active) {
          setMessage(authError?.message || "Inicia sesión para configurar los domicilios.");
          setMessageType("error");
          setLoading(false);
        }
        return;
      }

      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("business_id")
        .eq("id", authData.user.id)
        .maybeSingle();
      if (profileError || !profile?.business_id) {
        if (active) {
          setMessage(profileError?.message || "No se encontró la tienda.");
          setMessageType("error");
          setLoading(false);
        }
        return;
      }

      const { data, error } = await supabase
        .from("business_info")
        .select("public_courier_enabled")
        .eq("business_id", profile.business_id)
        .maybeSingle();
      if (error) {
        console.error("No se pudo cargar la configuración de domicilios:", error);
        if (active) {
          setMessage(error.message || "No se pudo cargar la configuración de domicilios.");
          setMessageType("error");
          setLoading(false);
        }
        return;
      }

      if (active) {
        setEnabled(data?.public_courier_enabled !== false);
        setLoading(false);
      }
    };

    loadSettings();
    return () => {
      active = false;
    };
  }, []);

  const toggleEnabled = async () => {
    const nextEnabled = !enabled;
    setSaving(true);
    setMessage("");
    try {
      const { data, error } = await supabase.functions.invoke(
        "crear-cuenta-domiciliario",
        {
          body: {
            action: "set-courier-portal-enabled",
            enabled: nextEnabled,
          },
        },
      );
      if (error) {
        let errorMessage =
          error.message || "No se pudo cambiar la configuración de domicilios.";
        if (error.context && typeof error.context.json === "function") {
          try {
            const response = await error.context.json();
            errorMessage = response?.error || errorMessage;
          } catch (parseError) {
            console.warn("No se pudo leer el error de configuración de domicilios:", parseError);
          }
        }
        throw new Error(errorMessage);
      }
      if (!data?.success || typeof data.enabled !== "boolean") {
        throw new Error(data?.error || "No se pudo cambiar la configuración de domicilios.");
      }
      setEnabled(data.enabled);
      setMessage(
        data.enabled
          ? "Las ofertas de domicilio vuelven a estar visibles para los domiciliarios."
          : "Las ofertas de tu tienda dejaron de mostrarse en el portal público y de enviarse a tu equipo vinculado.",
      );
      setMessageType("success");
    } catch (error) {
      console.error("No se pudo cambiar la configuración de domicilios:", error);
      setMessage(error.message || "No se pudo cambiar la configuración de domicilios.");
      setMessageType("error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-5">
      <header className="flex flex-col gap-4 rounded-2xl border border-white/[0.07] bg-gradient-to-br from-violet-500/[0.10] to-neutral-900/30 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="flex items-start gap-3">
          <div className="rounded-xl border border-violet-300/15 bg-violet-400/10 p-2.5 text-violet-300">
            <Bike size={21} />
          </div>
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-violet-300">
              Reparto
            </p>
            <h2 className="mt-1 text-xl font-black text-white">Domicilios</h2>
            <p className="mt-1 max-w-2xl text-xs leading-5 text-neutral-400">
              Controla si los pedidos de tu tienda se ofrecen a domiciliarios.
            </p>
          </div>
        </div>
        {!loading && (
          <span
            className={`inline-flex w-fit items-center gap-2 rounded-full border px-3 py-1.5 text-[10px] font-black uppercase tracking-wider ${
              enabled
                ? "border-emerald-400/20 bg-emerald-400/[0.07] text-emerald-200"
                : "border-neutral-500/20 bg-white/[0.03] text-neutral-400"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                enabled ? "bg-emerald-400" : "bg-neutral-500"
              }`}
            />
            {enabled ? "Activo" : "Pausado"}
          </span>
        )}
      </header>

      {message && (
        <p
          role="status"
          className={`rounded-xl border px-4 py-3 text-xs ${
            messageType === "error"
              ? "border-rose-400/20 bg-rose-400/[0.05] text-rose-200"
              : messageType === "success"
                ? "border-emerald-400/20 bg-emerald-400/[0.05] text-emerald-200"
                : "border-white/10 bg-white/[0.03] text-neutral-300"
          }`}
        >
          {message}
        </p>
      )}

      {loading ? (
        <SubLoading label="Cargando configuración de domicilios" className="py-16" />
      ) : (
        <article
          className={`overflow-hidden rounded-2xl border ${
            enabled
              ? "border-emerald-400/15 bg-emerald-400/[0.025]"
              : "border-white/[0.07] bg-neutral-900/30"
          }`}
        >
          <div className="flex flex-col gap-5 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
            <div className="flex items-start gap-3">
              <span
                className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  enabled
                    ? "bg-emerald-400/10 text-emerald-300"
                    : "bg-white/[0.05] text-neutral-400"
                }`}
              >
                {enabled ? <Globe size={19} /> : <Bike size={19} />}
              </span>
              <div>
                <p className="text-sm font-black text-white">
                  {enabled
                    ? "Ofertas de domicilio visibles"
                    : "Ofertas de domicilio pausadas"}
                </p>
                <p className="mt-1 max-w-2xl text-xs leading-5 text-neutral-400">
                  {enabled
                    ? "Los domicilios de tu tienda aparecen en el portal para que los domiciliarios públicos puedan tomarlos. Si tienes domiciliarios vinculados, también reciben primero estas ofertas."
                    : "Las ofertas de tu tienda no se mostrarán en el portal público ni se enviarán a tu equipo vinculado. Puedes activarlas nuevamente cuando quieras."}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center justify-between gap-4 rounded-xl border border-white/[0.06] bg-black/10 px-4 py-3 sm:justify-start">
              <span className="text-xs font-bold text-neutral-300">
                {enabled ? "Ofertas visibles" : "Ofertas pausadas"}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label={`${enabled ? "Desactivar" : "Activar"} domicilios`}
                onClick={toggleEnabled}
                disabled={saving}
                className={`relative h-7 w-12 shrink-0 rounded-full p-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 disabled:cursor-wait disabled:opacity-50 ${
                  enabled ? "bg-emerald-500" : "bg-white/15"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                    enabled ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
          </div>
          {enabled && (
            <div className="grid gap-px border-t border-white/[0.06] bg-white/[0.06] sm:grid-cols-2">
              <div className="flex gap-3 bg-neutral-950/30 p-4 sm:p-5">
                <Globe className="mt-0.5 shrink-0 text-violet-300" size={17} />
                <div>
                  <p className="text-xs font-bold text-neutral-200">Portal de domiciliarios</p>
                  <p className="mt-1 text-[11px] leading-5 text-neutral-500">
                    Tus ofertas quedan visibles para domiciliarios públicos en el portal.
                  </p>
                </div>
              </div>
              <div className="flex gap-3 bg-neutral-950/30 p-4 sm:p-5">
                <Users className="mt-0.5 shrink-0 text-violet-300" size={17} />
                <div>
                  <p className="text-xs font-bold text-neutral-200">Tu equipo</p>
                  <p className="mt-1 text-[11px] leading-5 text-neutral-500">
                    Si tienes domiciliarios vinculados, reciben primero las ofertas de la tienda.
                  </p>
                </div>
              </div>
            </div>
          )}
        </article>
      )}
    </section>
  );
};

export default Domicilios;
