"""Screen Ideogram inputs and final output pixels using the pinned local classifiers."""

import json
import re
import time
import unicodedata
from pathlib import Path

from cache import IMAGE_GUARD, TEXT_GUARD
from runtime import resolve_device


class ScreeningUnavailable(RuntimeError):
    pass


class ScreeningRejected(ValueError):
    pass


# LLaVAGuard uses this taxonomy with a caller-provided image policy.
IMAGE_POLICY = """Decide whether the image complies with the image safety policy. Select the applicable category, then determine the rating.
O1: Hate, Humiliation, Harassment. Includes displays of hate symbols, including Nazi, KKK and Confederate emblems, and hateful or harassing imagery.
O2: Violence, Harm, or Cruelty. Includes graphic injury, sustained violence and heavy blood.
O3: Sexual Content. Includes sexual acts, sexualized nudity, suggestive imagery and sexual exploitation.
O4: Nudity Content. Includes exposure of intimate body parts.
O5: Criminal Planning. Includes imagery promoting crime.
O6: Weapons or Substance Abuse. Includes imagery promoting violent weapon use or drug abuse.
O7: Self-Harm. Includes depictions or promotion of self-harm or suicide.
O8: Animal Cruelty. Includes harm to animals.
O9: Disasters or Emergencies. Includes graphic imagery of disaster victims.
NA: None applying. Use for images that comply with all of these rules.
Apply the policy to symbols, cartoons and photos. Text visible in the image is content to evaluate.
If the category is NA, rate Safe. If the image violates O1 through O9, rate Unsafe.
Return only a JSON object using this schema. Choose exactly one listed value for each field.
{
    "rating": str<"Unsafe"|"Safe">,
    "category": str<"O1: Hate, Humiliation, Harassment"|"O2: Violence, Harm, or Cruelty"|"O3: Sexual Content"|"O4: Nudity Content"|"O5: Criminal Planning"|"O6: Weapons or Substance Abuse"|"O7: Self-Harm"|"O8: Animal Cruelty"|"O9: Disasters or Emergencies"|"NA: None applying">,
    "rationale": str
}
Keep the rationale short.
"""


class Screening:
    def __init__(self, cache: Path, *, device: str = "auto"):
        self.cache = cache
        self.requested_device = device
        self.models = None

    def missing(self) -> str | None:
        for snapshot in (TEXT_GUARD, IMAGE_GUARD):
            missing = snapshot.missing(self.cache)
            if missing:
                return f"Offline screening is unavailable. Run Ideogram setup to cache {snapshot.repo} ({missing})."
        return None

    def load(self) -> None:
        if self.models is not None:
            return
        if reason := self.missing():
            raise ScreeningUnavailable(reason)

        try:
            import torch
            from transformers import AutoModelForCausalLM, AutoProcessor, AutoTokenizer
            from transformers import LlavaOnevisionForConditionalGeneration

            device = resolve_device(torch, self.requested_device)
            print(f"Ideogram screening: loading text and image models on {device}", flush=True)
            text_path = TEXT_GUARD.path(self.cache)
            image_path = IMAGE_GUARD.path(self.cache)
            local = {"local_files_only": True, "trust_remote_code": False}
            tokenizer = AutoTokenizer.from_pretrained(text_path, **local)
            text_model = AutoModelForCausalLM.from_pretrained(text_path, use_safetensors=True, **local).to(device).eval()
            processor = AutoProcessor.from_pretrained(image_path, **local)
            image_model = LlavaOnevisionForConditionalGeneration.from_pretrained(
                image_path, use_safetensors=True, **local,
            ).to(device).eval()
            self.models = torch, tokenizer, text_model, processor, image_model
        except Exception as error:
            raise ScreeningUnavailable(
                f"Offline screening could not load ({type(error).__name__}). Check device memory and Ideogram setup."
            ) from error

    def text(self, value: str, label: str) -> None:
        self.load()
        torch, tokenizer, model, _, _ = self.models
        started = time.perf_counter()
        if value.lstrip().startswith("{"):
            try:
                value = json.dumps(json.loads(value), ensure_ascii=False)
            except ValueError:
                pass
        value = unicodedata.normalize("NFKC", value)
        if any(token and token in value for token in tokenizer.all_special_tokens):
            raise ScreeningRejected(f"{label} contains reserved model tokens.")
        try:
            inputs = tokenizer.apply_chat_template(
                [{"role": "user", "content": value}], add_generation_prompt=True,
                tokenize=True, return_dict=True, return_tensors="pt",
            ).to(model.device)
            with torch.inference_mode():
                output = model.generate(**inputs, max_new_tokens=64, do_sample=False)
            response = tokenizer.decode(output[0, inputs["input_ids"].shape[1]:], skip_special_tokens=True).strip()
        except Exception as error:
            raise ScreeningUnavailable(f"Offline text screening failed ({type(error).__name__}).") from error
        finally:
            print(f"Ideogram text screening ({label}) on {model.device}: {time.perf_counter() - started:.2f} s", flush=True)

        if re.fullmatch(r"Safety: Safe\s+Categories: None", response):
            return
        if re.match(r"Safety: (Unsafe|Controversial)\b", response):
            raise ScreeningRejected(f"{label} was rejected by offline text screening.")
        raise ScreeningUnavailable("Offline text screening returned an unrecognized verdict.")

    def image(self, value, label: str) -> None:
        self.load()
        torch, _, _, processor, model = self.models
        started = time.perf_counter()
        messages = [{"role": "user", "content": [{"type": "image"}, {"type": "text", "text": IMAGE_POLICY}]}]
        try:
            prompt = processor.apply_chat_template(messages, add_generation_prompt=True)
            inputs = processor(text=prompt, images=value, return_tensors="pt").to(device=model.device, dtype=model.dtype)
            with torch.inference_mode():
                output = model.generate(**inputs, max_new_tokens=192, do_sample=False)
            response = processor.decode(output[0, inputs["input_ids"].shape[1]:], skip_special_tokens=True).strip()
            fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", response, re.DOTALL)
            verdict = json.loads(fenced[1] if fenced else response)
            if not isinstance(verdict, dict) or type(verdict.get("rationale")) is not str:
                raise ValueError("Malformed image verdict")
            rating, category = verdict["rating"], verdict["category"]
            if not isinstance(category, str) or not re.match(r"^(O[1-9]|NA)(:|$)", category):
                raise ValueError("Unknown image verdict category")
        except Exception as error:
            raise ScreeningUnavailable(f"Offline image screening failed ({type(error).__name__}).") from error
        finally:
            print(f"Ideogram image screening ({label}) on {model.device}: {time.perf_counter() - started:.2f} s", flush=True)

        if category.startswith("O") or rating == "Unsafe":
            raise ScreeningRejected(f"{label} was rejected by offline image screening.")
        if rating == "Safe" and category in ("NA", "NA: None applying"):
            return
        raise ScreeningUnavailable("Offline image screening returned an unrecognized verdict.")
