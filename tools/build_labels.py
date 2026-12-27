import sys, json, base64, numpy as np, onnxruntime as ort
sys.path.insert(0, '/home/claude/vendor/oc'); sys.path.insert(0, '.')
from open_clip.tokenizer import SimpleTokenizer
from food_labels import LABELS
tok = SimpleTokenizer()
sess = ort.InferenceSession('/mnt/user-data/uploads/Downloads/text_model_quantized.onnx')
SOT, EOT = tok.encoder['<start_of_text>'], tok.encoder['<end_of_text>']
def enc(text):
    ids = [SOT] + tok.encode(text)[:75] + [EOT]
    return np.array([ids + [EOT] * (77 - len(ids))], dtype=np.int64)   # HF流：EOTで埋める（先頭のEOT位置を使う）
TEMPL = ['a photo of {}, a type of food.', 'a photo of {} on a plate.', 'a close-up photo of {}.', 'a top-down photo of {}.']
embs = []
for ja, en, parts in LABELS:
    v = np.mean([ (lambda e: e / np.linalg.norm(e))(sess.run(None, {'input_ids': enc(t.format(en))})[0][0]) for t in TEMPL ], axis=0)
    embs.append(v / np.linalg.norm(v))
E = np.stack(embs).astype(np.float32)
out = {'dim': 512, 'labels': [{'ja': ja, 'en': en, 'parts': parts} for ja, en, parts in LABELS],
       'emb': base64.b64encode(E.tobytes()).decode()}
json.dump(out, open('/home/claude/pfc-note/data/food_labels.json', 'w'), ensure_ascii=False, separators=(',', ':'))
np.save('/tmp/E.npy', E)
print(E.shape, 'saved')
